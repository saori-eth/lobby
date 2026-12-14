// The inside of a block that has a program: once the visitor has stepped through the wall, the block
// is the world.
//
// A program makes a whole scene of its own and draws it its own way: its sky, its lights and shadows,
// its fog, its tone mapping and bloom. Inside the block the page draws that in place of the world (no
// grid, no sky, no other blocks), and outside none of it. The page keeps the camera: the eye is the
// visitor's own head, handed to the program in the block's frame every frame, so walking and looking
// never wait on a program.
//
// `Interior` is the seam. This file knows how the page gets an interior ready, when it steps in and
// out, and how a frame of it is drawn. It does not know where an interior comes from: `source` says
// which block has one and how to load it. Today that is trusted content of the dev world (see
// ./dev-program). A stranger's program will run in a sandboxed frame, and what stands behind this
// same interface then is the page's own mirror of that program's scene.

import * as THREE from 'three/webgpu';
import type { BlockInfo, Blocks } from './blocks';
import type { World } from './world';

/** What the page gives a program. */
export interface InteriorHost {
  /**
   * The page's renderer, ready to draw. It is the page's: the world draws with it, in a linear output
   * colour space, without tone mapping and without shadow maps (see ./world), also while `create` runs.
   * What an interior must change on it, it changes in `enter` and puts back in `leave`.
   */
  renderer: THREE.WebGPURenderer;
  /**
   * The visitor's eye in the interior's frame. The page moves it every frame and its projection follows
   * the window. It has no parent. The program draws with it and never moves it.
   */
  camera: THREE.PerspectiveCamera;
  /** One short line for the panel about how far `create` has come. */
  report(text: string): void;
}

/**
 * A block's interior, as its program hands it over. Its frame is in metres with +Y up and the origin
 * on the ground in the middle of the part meant to be walked. The page puts that origin at the middle
 * of the block's floor and may turn the interior about Y by quarter turns, which it does by where it
 * puts the camera and never by moving the scene.
 */
export interface Interior {
  /** Everything that is drawn inside. */
  scene: THREE.Scene;
  /** Once a frame while the visitor is inside, before `render`. Both in seconds. */
  update(time: number, delta: number): void;
  /** Draws one picture to the canvas with the host's camera. */
  render(): void | Promise<void>;
  /** The canvas changed: its size in CSS pixels and how many device pixels one of them is. */
  resize(width: number, height: number, pixelRatio: number): void;
  /** The visitor stepped in: take what must change on the renderer, start sound. */
  enter(): void;
  /** The visitor stepped out: put the renderer back exactly, stop sound. */
  leave(): void;
  /** Frees everything. */
  dispose(): void;
  /** The part of the scene meant to be walked, in metres around the origin. */
  extent: { halfX: number; halfZ: number; height: number };
  /**
   * Where on the extent's edge a visitor should come in, and which way they then face (radians to the
   * left of -Z), to walk into the best first picture.
   */
  entry: { position: [number, number, number]; yaw: number };
}

/**
 * A program: it does all its modelling in `create` and has the renderer build everything it draws
 * with, so the first picture after `enter` does not stall. That may take seconds. It touches nothing
 * of the page but what `InteriorHost` gives it.
 */
export interface Program {
  create(host: InteriorHost): Promise<Interior>;
}

/** How a block's program is got, and how its interior is turned in the block's box. */
export interface ProgramSource {
  /** `block` is the block the program is for: one that runs behind the wall is made for its host, its owner and its box. */
  load(block: BlockInfo): Promise<Program>;
  /**
   * Quarter turns of the interior about Y, to the left as seen from above. Without it the interior is
   * turned so that its entry lies nearest to where the page starts.
   */
  turns?: number;
}

/** Where an interior stands: `create` runs, it waits to be stepped into, it is what is drawn, or it failed. */
export type InteriorState = 'starting' | 'ready' | 'entered' | 'failed';

export interface InteriorInfo {
  /** The peer that hosts the block, and the identity it belongs to, in hex. */
  host: string;
  owner: string;
  state: InteriorState;
  /** The program's last line of progress, or why it failed. */
  report: string;
  /** Quarter turns of the interior in the block's box, known once it is ready. */
  turns: number;
}

export interface Interiors {
  /**
   * Call once a frame, after the rig has moved and the world's matrices are up to date. Draws the
   * interior the visitor is inside, if there is one and it is ready, and says whether it did: if not,
   * the world is still to be drawn this frame.
   */
  draw(time: number, delta: number): boolean;
  /** What is known of each interior. For a test or the console. */
  list(): InteriorInfo[];
  /** The interior of this host's block once it is ready. For a test or the console. */
  of(host: string): Interior | undefined;
}

/** How far past the wall the rig must be before the picture changes, in metres, so standing on the line does not flicker. */
const STEP = 0.3;

/**
 * How long an interior is kept after the visit to its block ended, in seconds. A visit ends when the
 * visitor walks some metres away or the node is lost for a moment, and a program takes seconds to get
 * ready again, so its interior outlives a walk around the corner.
 */
const LINGER_SECONDS = 30;

/**
 * The most device pixels to one CSS pixel while an interior is drawn. The world draws at up to 2 (see
 * ./world), which its few flat things afford. An interior draws a whole scene several times over (its
 * mirror, its shadows, its bloom), and the street was made, and looked at, with at most 1.5. The page
 * lowers the renderer's ratio as the visitor steps in and puts it back as they step out.
 */
const INSIDE_PIXEL_RATIO = 1.5;

/** What an interior may change on the renderer between `enter` and `leave`, as it was before `enter`. */
interface RendererState {
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  outputColorSpace: string;
  shadows: boolean;
  shadowType: THREE.ShadowMapType;
  target: THREE.RenderTarget | null;
  clearColor: THREE.Color;
  clearAlpha: number;
}

function readState(renderer: THREE.WebGPURenderer): RendererState {
  return {
    toneMapping: renderer.toneMapping,
    toneMappingExposure: renderer.toneMappingExposure,
    outputColorSpace: renderer.outputColorSpace,
    shadows: renderer.shadowMap.enabled,
    shadowType: renderer.shadowMap.type,
    target: renderer.getRenderTarget(),
    clearColor: renderer.getClearColor(new THREE.Color()),
    clearAlpha: renderer.getClearAlpha(),
  };
}

/** Puts the renderer back as `state` has it, and names what had to be put back. */
function writeState(renderer: THREE.WebGPURenderer, state: RendererState): string[] {
  const now = readState(renderer);
  const changed: string[] = [];
  if (now.toneMapping !== state.toneMapping) changed.push('toneMapping');
  if (now.toneMappingExposure !== state.toneMappingExposure) changed.push('toneMappingExposure');
  if (now.outputColorSpace !== state.outputColorSpace) changed.push('outputColorSpace');
  if (now.shadows !== state.shadows) changed.push('shadowMap.enabled');
  if (now.shadowType !== state.shadowType) changed.push('shadowMap.type');
  if (now.target !== state.target) changed.push('the render target');
  if (!now.clearColor.equals(state.clearColor) || now.clearAlpha !== state.clearAlpha) changed.push('the clear colour');
  if (changed.length === 0) return changed;
  renderer.toneMapping = state.toneMapping;
  renderer.toneMappingExposure = state.toneMappingExposure;
  renderer.outputColorSpace = state.outputColorSpace;
  renderer.shadowMap.enabled = state.shadows;
  renderer.shadowMap.type = state.shadowType;
  renderer.setRenderTarget(state.target);
  renderer.setClearColor(state.clearColor, state.clearAlpha);
  return changed;
}

/** One block's interior and how the page stands with it. */
interface Held {
  host: string;
  owner: string;
  state: InteriorState;
  report: string;
  /** Set once `create` has answered. */
  interior: Interior | undefined;
  /** The visitor's eye in the interior's frame: what `InteriorHost.camera` is. */
  camera: THREE.PerspectiveCamera;
  turns: number;
  /** Whether the rig is inside the block's box, with the step at the wall. Kept also while the interior is not ready. */
  inside: boolean;
  /** Seconds since the block was last visited. */
  unvisited: number;
  /** False once the page has given the interior up while `create` still runs: it is disposed of when it arrives. */
  wanted: boolean;
  /** The renderer as it was before `enter`, while entered. */
  before: RendererState | undefined;
  /** The renderer's pixel ratio before the page lowered it for the interior, while entered and lowered. */
  ratio: number | undefined;
  /** A picture the program is still drawing: no other is begun until it is done. */
  drawing: boolean;
}

/**
 * Keeps the interior of every visited block that has a program.
 *
 * `source` says whether a block has a program. `say` sets the panel's line about interiors; it is
 * called when there is something new to say, not every frame.
 */
export function createInteriors(
  world: World,
  blocks: Blocks,
  source: (block: BlockInfo) => ProgramSource | undefined,
  say: (text: string) => void,
): Interiors {
  const held = new Map<string, Held>();
  const { renderer } = world;
  // The WebGL 2 the renderer falls back to draws the world (decision 34). An interior is not drawn with
  // it yet: the panel says so and the world stays.
  const drawable = world.backend === 'webgpu';
  let undrawn = '';

  const whose = (owner: string) => `${owner.slice(0, 8)}'s`;

  /** The panel's line: the interior the visitor is in or the one being got ready, before any other. */
  function tell(): void {
    const all = [...held.values()];
    const order: InteriorState[] = ['entered', 'starting', 'failed', 'ready'];
    const first = order.flatMap((state) => all.filter((one) => one.state === state))[0];
    if (!first) return say(undrawn || 'none');
    const name = whose(first.owner);
    if (first.state === 'entered') say(`inside ${name}`);
    else if (first.state === 'starting') say(`${name} getting ready${first.report ? `: ${first.report}` : ''}`);
    else if (first.state === 'failed') say(`${name} failed: ${first.report}`);
    else say(`${name} ready`);
  }

  function fail(one: Held, error: unknown): void {
    // The whole error goes to the console; the panel has room for a line.
    console.error(`the interior of ${whose(one.owner)} block failed`, error);
    if (one.state === 'entered') stepOut(one);
    one.state = 'failed';
    one.report = String(error).split('\n')[0].slice(0, 120);
    tell();
  }

  function start(block: BlockInfo, from: ProgramSource): void {
    const one: Held = {
      host: block.host,
      owner: block.owner,
      state: 'starting',
      report: '',
      interior: undefined,
      camera: new THREE.PerspectiveCamera(),
      turns: 0,
      inside: false,
      unvisited: 0,
      wanted: true,
      before: undefined,
      ratio: undefined,
      drawing: false,
    };
    held.set(block.host, one);
    project(one);
    const host: InteriorHost = {
      renderer,
      camera: one.camera,
      report(text) {
        if (one.state !== 'starting' || !one.wanted) return;
        one.report = text;
        tell();
      },
    };
    from
      .load(block)
      .then((program) => program.create(host))
      .then(
        (interior) => {
          if (!one.wanted) return interior.dispose();
          // A program that was given another copy of three makes things the page's renderer cannot
          // draw. That is a mistake of how the page is served, and is said here once and plainly.
          if (!(interior.scene instanceof THREE.Scene)) throw new Error('the program was not given the page’s own copy of three');
          one.interior = interior;
          one.turns = from.turns ?? turnsTowardStart(block, interior);
          interior.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
          one.state = 'ready';
          one.report = '';
          tell();
        },
      )
      .catch((error: unknown) => {
        if (one.wanted) fail(one, error);
      });
    tell();
  }

  /** Gives an interior up, for good. */
  function drop(one: Held): void {
    held.delete(one.host);
    if (one.state === 'entered') stepOut(one);
    one.wanted = false;
    try {
      one.interior?.dispose();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as it was disposed of`, error);
    }
    one.interior = undefined;
    tell();
  }

  function stepIn(one: Held): void {
    one.before = readState(renderer);
    one.state = 'entered';
    try {
      const ratio = renderer.getPixelRatio();
      if (ratio > INSIDE_PIXEL_RATIO) {
        one.ratio = ratio;
        renderer.setPixelRatio(INSIDE_PIXEL_RATIO);
        one.interior!.resize(window.innerWidth, window.innerHeight, INSIDE_PIXEL_RATIO);
      }
      one.interior!.enter();
      tell();
    } catch (error) {
      fail(one, error);
    }
  }

  /** Has the interior give the renderer back, and makes sure of it: the world must come back exactly as it was. */
  function stepOut(one: Held): void {
    one.state = 'ready';
    try {
      one.interior?.leave();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as the visitor left`, error);
    }
    const left = one.before ? writeState(renderer, one.before) : [];
    one.before = undefined;
    // The ratio was the page's own to lower, so putting it back is nothing to warn of.
    if (one.ratio !== undefined) {
      renderer.setPixelRatio(one.ratio);
      one.ratio = undefined;
      try {
        one.interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      } catch (error) {
        console.error(`the interior of ${whose(one.owner)} block failed as the canvas changed`, error);
      }
    }
    if (left.length) console.warn(`the interior of ${whose(one.owner)} block did not put back ${left.join(', ')} when the visitor left; the page did`);
    tell();
  }

  /** The interior's camera sees as the world's does: the same field of view for the same window. */
  function project(one: Held): void {
    const { camera } = one;
    const from = world.camera;
    if (camera.fov === from.fov && camera.aspect === from.aspect && camera.near === from.near && camera.far === from.far) return;
    camera.fov = from.fov;
    camera.aspect = from.aspect;
    camera.near = from.near;
    camera.far = from.far;
    camera.updateProjectionMatrix();
  }

  const center = new THREE.Vector3();
  const toInterior = new THREE.Matrix4();
  const shift = new THREE.Matrix4();
  const scale = new THREE.Vector3();

  /**
   * Puts the interior's camera where the world's is, in the interior's frame: its origin is the middle
   * of the block's floor, and it is turned by the interior's quarter turns.
   */
  function place(one: Held, block: BlockInfo): void {
    project(one);
    center.set(block.min.x + block.size.x / 2, 0, block.min.z + block.size.z / 2);
    toInterior.makeRotationY((-one.turns * Math.PI) / 2).multiply(shift.makeTranslation(-center.x, -center.y, -center.z));
    one.camera.matrix.multiplyMatrices(toInterior, world.camera.matrixWorld).decompose(one.camera.position, one.camera.quaternion, scale);
    one.camera.updateMatrixWorld();
  }

  /** Whether the rig is in the box, given whether it was: it is in from `STEP` inside the wall, and out from `STEP` outside. */
  function isInside(block: BlockInfo, was: boolean): boolean {
    const margin = was ? -STEP : STEP;
    const { x, y, z } = world.rig.position;
    const inX = x >= block.min.x + margin && x <= block.min.x + block.size.x - margin;
    const inZ = z >= block.min.z + margin && z <= block.min.z + block.size.z - margin;
    // Nobody walks through the floor or the roof, so there is no step there.
    return inX && inZ && y >= (was ? -STEP : 0) && y < block.size.y;
  }

  /**
   * The quarter turns that put the interior's entry nearest to where the page starts, the world's
   * origin: the home block stands beside it, and whoever walks in from there walks into the picture
   * the program meant to be the first. It is the same for every visitor.
   */
  function turnsTowardStart(block: BlockInfo, interior: Interior): number {
    const [x, , z] = interior.entry.position;
    const middle = new THREE.Vector3(block.min.x + block.size.x / 2, 0, block.min.z + block.size.z / 2);
    let best = 0;
    let nearest = Infinity;
    for (let turns = 0; turns < 4; turns += 1) {
      const entry = new THREE.Vector3(x, 0, z).applyAxisAngle(THREE.Object3D.DEFAULT_UP, (turns * Math.PI) / 2).add(middle);
      if (entry.length() < nearest - 1e-6) [best, nearest] = [turns, entry.length()];
    }
    return best;
  }

  // The world's own listener has given the renderer its new size by now: it was added first.
  window.addEventListener('resize', () => {
    for (const one of held.values()) {
      project(one);
      try {
        one.interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      } catch (error) {
        fail(one, error);
      }
    }
  });

  return {
    draw(time, delta) {
      const near = new Map(blocks.list().map((block) => [block.host, block]));
      for (const block of near.values()) {
        if (held.has(block.host) || block.visit !== 'visiting') continue;
        const from = source(block);
        if (!from) continue;
        if (drawable) start(block, from);
        else if (!undrawn) {
          undrawn = `${whose(block.owner)} is not drawn with WebGL 2`;
          tell();
        }
      }

      let entered: Held | undefined;
      let enteredBlock: BlockInfo | undefined;
      for (const one of [...held.values()]) {
        const block = near.get(one.host);
        // A block that went, or went to another owner, takes its interior with it.
        if (!block || block.owner !== one.owner) {
          drop(one);
          continue;
        }
        one.inside = isInside(block, one.inside);
        if (one.state === 'ready' && one.inside) stepIn(one);
        else if (one.state === 'entered' && !one.inside) stepOut(one);
        // Whoever stands in an interior keeps it, visited or not.
        one.unvisited = block.visit === 'visiting' || one.state === 'entered' ? 0 : one.unvisited + delta;
        if (one.unvisited > LINGER_SECONDS) drop(one);
        else if (one.state === 'entered') [entered, enteredBlock] = [one, block];
      }
      if (!entered || !enteredBlock) return false;

      // The picture before is still being drawn: it stays on the canvas, and the world is not drawn over it.
      if (entered.drawing) return true;
      const one = entered;
      const interior = one.interior!;
      place(one, enteredBlock);
      // The other people inside would be drawn here. The world's scene draws avatars with materials that
      // write the colours the screen shows (see ./world), which would come out wrong through an
      // interior's tone mapping, so for now nobody else is seen inside.
      try {
        interior.update(time, delta);
        const drawn = interior.render();
        if (drawn) {
          one.drawing = true;
          drawn.then(
            () => (one.drawing = false),
            (error: unknown) => {
              one.drawing = false;
              fail(one, error);
            },
          );
        }
      } catch (error) {
        fail(one, error);
        return false;
      }
      return true;
    },
    list: () => [...held.values()].map(({ host, owner, state, report, turns }) => ({ host, owner, state, report, turns })),
    of: (host) => held.get(host)?.interior,
  };
}
