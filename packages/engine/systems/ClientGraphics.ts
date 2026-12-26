// The renderer, the person's eye and the camera everything is drawn with. It is also what draws a
// frame and what has the browser call for one: the world's tick is run from the renderer's frame
// callback, and ends in a picture of the outside world (./ClientStage has its scene) unless something
// else has covered the canvas.
//
// THE HIDDEN PAGE. A browser calls for no frame of a page that nobody sees: a tab behind another, a window that is
// minimised or covered. The person is still in the world, where others see them, so the world goes on without its
// pictures (`hidden`), by a worker's clock (../extras/tab/TabTicks): their body falls and lands, what carries them
// carries them on, and the program of the block they are in gets its frames.
//
// The renderer is three.js's WebGPU renderer: WebGPU is the graphics contract, and with WebGL 2 the street
// draws but no inside runs. Where a browser has no WebGPU the same renderer draws with WebGL 2 instead, so
// every material of the page is a node material written in TSL, which three.js turns into WGSL for
// the one and GLSL for the other. `?webgl` in the address asks for WebGL 2 outright.
//
// The page's materials write the colours the screen shows, and blend in them: a block's walls add
// their light to what is behind them as the eye sees it. So the renderer is told that its output is
// already in its working colour space and converts nothing. Its other way, to draw into a half-float
// target and convert in a second pass over the whole screen, would dim every glow and cost a phone or
// a headset that pass each frame. A material that works in linear light (the avatars' does) ends with
// the sRGB transfer itself.

import * as THREE from 'three/webgpu';
import { System } from './System';
import { tabTicks } from '../extras/tab/TabTicks';
import { streetDistance } from '../extras/world/streetDistance';

/** How far the camera draws at all, in metres. The insides of blocks see as far, whatever there is how far off on the street (../extras/world/streetDistance). */
const FAR_PLANE = 10_000;

/** How long a tick of a hidden page is, in milliseconds: as a block's host ticks, and well within `World.maxDelta`, or its time would run slow. */
const HIDDEN_TICK_MS = 50;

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
 * load, for something that is expected.
 */
async function wantsWebGL(): Promise<boolean> {
  if (new URLSearchParams(location.search).has('webgl')) return true;
  // The page's types do not know WebGPU; this is all of it that is asked here.
  const { gpu } = navigator as { gpu?: { requestAdapter(): Promise<object | null> } };
  return gpu === undefined || (await gpu.requestAdapter()) === null;
}

/** What `ClientGraphics` emits. */
export interface GraphicsEvents {
  /** The renderer is ready to draw, and `backend` is what it draws with. It comes once, at the end of `init`. */
  ready: [backend: 'webgpu' | 'webgl2'];
  /**
   * The renderer could not be started, and `error` is why. If this happens before `ready`, `init`
   * then fails with the same error, so the world is not started.
   */
  failed: [error: unknown];
  /**
   * The window changed its size, to `width` by `height` CSS pixels. The renderer and the camera have the
   * new size already when this is heard.
   */
  resize: [width: number, height: number];
  /** What is small on the street ends elsewhere now, at `metres` (`streetDistance`). */
  horizon: [metres: number];
  /**
   * The graphics device was lost: a driver reset, a GPU process that the browser ended, or the GPU itself
   * hung. Nothing is drawn any more: three does nothing more with a lost device, and this renderer is not
   * made again (./ClientRecovery loads the page anew). `message` is the browser's. A device the page gave
   * up itself is no loss and is not said. A device lost before `start` (while three made it, or while the
   * other systems were initialised) is said once every system has been started, so that whoever listens
   * from its own `start` on hears it.
   */
  lost: [message: string];
}

/** Has a camera project as this renderer draws: which way depth runs, and from where to where. The renderer does it by itself, though only to a camera it is handed. */
export function suit(camera: THREE.PerspectiveCamera, renderer: Pick<THREE.WebGPURenderer, 'coordinateSystem' | 'reversedDepthBuffer'>): void {
  camera.coordinateSystem = renderer.coordinateSystem;
  (camera as unknown as { _reversedDepth: boolean })._reversedDepth = renderer.reversedDepthBuffer;
  camera.updateProjectionMatrix();
}

/**
 * The renderer as a system. `init` makes the renderer and waits for it: which backend it draws
 * with is only known once the browser has answered, and nothing can be drawn before. `start` has the
 * renderer build what the spares are drawn with and then begins the frames, each of which is one tick
 * of the world.
 */
export class ClientGraphics extends System<GraphicsEvents> {
  /** The page's renderer. The world is drawn with it, in a linear output colour space, without tone mapping and without shadow maps. */
  renderer!: THREE.WebGPURenderer;
  /** What the renderer draws with: WebGPU, or the WebGL 2 it falls back to. */
  backend!: 'webgpu' | 'webgl2';
  /** The person's eye: where their head is for everybody else. It rides on the rig, and its projection follows the window. */
  camera!: THREE.PerspectiveCamera;
  /** The rig the camera rides on: moving it moves the person. */
  rig!: THREE.Group;

  /**
   * The camera everything is drawn with: the outside world in `commit`, and the inside of a block. It stands in the
   * world by itself and is never what a person's eye is read from. ./ClientControls moves it, to where the highest
   * of its bindings has it.
   */
  view!: THREE.PerspectiveCamera;

  /**
   * Whether something else has drawn the canvas in this tick, so that the outside world is not drawn over it in
   * `commit`. Whoever sets it does so in every tick, before `commit`.
   */
  covered = false;

  /** Whether nobody sees the page (THE HIDDEN PAGE). Its ticks go on, and whatever draws in one leaves that out. */
  hidden = false;
  /** Whether the frames have begun, and what stops the clock of a hidden page while it runs. */
  #begun = false;
  #stopClock: (() => void) | undefined;

  /** Whether the boxes of blocks are drawn on the street (../entities/Block): a person may turn them on with ../ui/Tablet. */
  blockOutlines = false;

  /** How many device pixels of the canvas one CSS pixel is to have. Inside a block ./ClientInteriors holds the renderer to fewer. */
  pixelRatio = 1;
  #quality: 'low' | 'auto' | 'high' = 'auto';
  #rescale = false;
  #touch?: MediaQueryList;

  /** Whether `start` has been called: a loss before is kept in `#early` and said from `start`. */
  #started = false;
  /** The browser's message for a device lost before `start`. */
  #early: string | undefined;

  /**
   * How far off what is small on the street ends, in metres (../extras/world/streetDistance), by the graphics quality.
   * The streaks of the lights, the boxes of blocks, and the building previews drawn and those the node sends follow it.
   * The ground, buildings and people are seen farther, and an inside keeps its own projection.
   */
  get streetDistance(): number {
    return streetDistance(this.#quality);
  }

  /**
   * Whether the street's ground mirrors the buildings and lamps, and not the sky alone (../extras/world/ground). It
   * costs no draw call but as many triangles again, which counts where triangles are dear: so by itself it is left
   * out on a phone or a tablet and with WebGL 2, and High or Low settles it.
   */
  get mirrors(): boolean {
    if (this.#quality !== 'auto') return this.#quality === 'high';
    return this.backend === 'webgpu' && !(this.#touch ??= matchMedia('(pointer: coarse)')).matches;
  }

  /** Emits `horizon` if the street's distance changed with it. */
  setQuality(quality: 'low' | 'auto' | 'high'): void {
    if (this.#quality === quality) return;
    const old = this.streetDistance;
    this.#quality = quality;
    if (old !== this.streetDistance) this.emit('horizon', this.streetDistance);
    this.#rescale = true;
  }

  preTick(): void {
    if (!this.#rescale) return;
    this.#rescale = false;
    const normal = Math.min(2, window.devicePixelRatio);
    this.pixelRatio = this.#quality === 'low' ? Math.min(1, normal * .75)
      : this.#quality === 'high' ? Math.max(normal, 1.5) : normal;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.emit('resize', innerWidth, innerHeight);
  }

  /**
   * Makes the renderer and the eye on its rig, puts the canvas in the page and waits for the renderer.
   * Then it emits `ready`. If any of that fails it emits `failed` and fails with the same error.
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
    const params = new URLSearchParams(location.search);
    const renderer = new THREE.WebGPURenderer({
      antialias: true,
      // The page never shows through the canvas.
      alpha: false,
      powerPreference: 'high-performance',
      forceWebGL: await wantsWebGL(),
      // Depth is as fine at a kilometre as at arm's length. The usual way round nearly all of it goes to the first
      // metre: two surfaces 5 cm apart then flicker from 200 m on. Without clip control WebGL 2 keeps the usual one.
      reversedDepthBuffer: true,
      // How long the GPU takes for a picture, for ./ClientCrowdBench alone: asking costs a little in every frame.
      trackTimestamp: params.has('crowd') || params.has('crowdtris'),
    });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.pixelRatio = Math.min(window.devicePixelRatio, 2);
    renderer.setPixelRatio(this.pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(DARK);
    // three's own handling stays: it logs and draws nothing more. Its WebGPU backend never calls this for
    // a device that was destroyed on purpose. A device lost while three makes it is said to three only
    // once its `init` has the device, and `init` then goes on as if nothing had happened.
    const lose = renderer.onDeviceLost.bind(renderer);
    renderer.onDeviceLost = (info) => {
      lose(info);
      if (this.#started) this.emit('lost', info.message);
      else this.#early ??= info.message;
    };
    // With WebGL 2 the canvas has an alpha all the same, and the ground that mirrors leaves less than 1 in it (../extras/world/ground).
    // The page's colour would show there, where the street is to be black.
    renderer.domElement.style.backgroundColor = '#000';
    document.body.appendChild(renderer.domElement);

    const camera = new THREE.PerspectiveCamera(fieldOfView(), window.innerWidth / window.innerHeight, 0.05, FAR_PLANE);
    const rig = new THREE.Group();
    rig.add(camera);

    const view = camera.clone();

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
    // The stage reads the projection before the renderer's first draw.
    for (const eye of [camera, view]) suit(eye, renderer);

    this.renderer = renderer;
    this.backend = 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2';
    this.camera = camera;
    this.rig = rig;
    this.view = view;
  }

  /**
   * Has the spares of ./ClientStage compiled, and when that is done begins the frames: the world's clock is taken to that
   * moment, so that the first tick is a short one, and from then on every frame the renderer calls for
   * is a tick of the world. The other systems are started meanwhile, so the node is being found while the
   * renderer builds.
   *
   * While the page is hidden another clock ticks the world (THE HIDDEN PAGE), but not before the person has arrived
   * (./ClientArrival): what they are shown first is loaded for a page that is seen. When the page is shown again the
   * world's clock is taken to that moment, so the first tick after it is a short one too.
   *
   * If the device was lost before, nothing is compiled and no frame is asked for: on a device lost while
   * three made it, the compiling was seen never to end in Chromium. The loss is said instead, once the
   * systems after this one have been started too.
   */
  start(): void {
    this.#started = true;
    const early = this.#early;
    if (early !== undefined) {
      queueMicrotask(() => this.emit('lost', early));
      return;
    }
    document.addEventListener('visibilitychange', this.#look);
    const { scene, spares } = this.world.stage;
    // Built for the scene they would be drawn in: its lights and its fog, if it has any, are part of a material's shader.
    void this.renderer.compileAsync(spares, this.camera, scene).then(() => {
      this.#begun = true;
      this.#look();
      return this.renderer.setAnimationLoop(this.#frame);
    }).catch(error => this.emit('failed', error));
  }

  /** One frame, at `time` in milliseconds: a tick of the world. One that comes to a hidden page all the same is left out, since its own clock ticks. */
  readonly #frame = (time: number): void => {
    if (!this.hidden) this.world.tick(time);
  };

  /** Takes note of whether the page is seen, and has the frames or the clock of a hidden page go on from now. */
  readonly #look = (): void => {
    this.hidden = document.hidden;
    this.#stopClock?.();
    this.#stopClock = undefined;
    this.world.resync();
    if (this.hidden && this.#begun) this.#stopClock = tabTicks(HIDDEN_TICK_MS, this.#unseen);
  };

  /** One tick of a hidden page. The world stands still for somebody who has not arrived. In one without ./ClientArrival nobody is waited for. */
  readonly #unseen = (): void => {
    if (this.world.arrival?.ready ?? true) this.world.tick(performance.now());
    else this.world.resync();
  };

  /** Warm the skyline or take the photograph. Draw synchronously because
   * compileAsync can rebind an offscreen target after we restore the player's view. */
  photographStreet(camera: THREE.PerspectiveCamera, target: THREE.RenderTarget, preload = false) {
    const { renderer, world: { stage } } = this;
    try {
      this.drawStreet(camera, target);
    } finally {
      stage.turnTo();
    }
    if (!preload) return renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
  }

  /** Draws the street as `camera` sees it into a target, or into the first `height` pixels of its height. It is there for that camera afterwards, until the stage prepares it for the page's own again. */
  drawStreet(camera: THREE.PerspectiveCamera, target: THREE.RenderTarget, height = target.height): void {
    const { renderer, world: { stage } } = this;
    suit(camera, renderer);
    camera.updateMatrixWorld();
    const previous = renderer.getRenderTarget();
    try {
      stage.turnTo(camera, height);
      renderer.setRenderTarget(target);
      renderer.render(stage.scene, camera);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  /** Draws the outside world with `view`, unless the canvas is `covered` or the page `hidden`. */
  commit(): void {
    if (!this.covered && !this.hidden) this.renderer.render(this.world.stage.scene, this.view);
  }
}

declare module '../World' {
  interface Systems {
    graphics: ClientGraphics;
  }
}
