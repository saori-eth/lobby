// The scene of one block's interior, and everything the page's renderer does for a visitor inside.
//
// A program behind the wall describes things (./wire); ./mirror makes three objects of them. This file
// holds what is drawn with those objects and is not an object itself: the background and the fog, the
// environment the surfaces reflect, the planar mirror, the picture's last steps (bloom, vignette,
// grain, tone mapping, the screen's colour space), the switch for shadow maps, where the page hangs the
// people inside, and sound. It also gets an interior ready before anybody steps in, by really
// drawing it into a tiny target a piece at a time (THE WARM PASS, below).
//
// THE RENDERER is the page's. It draws the world in a linear colour space with no tone mapping and no
// shadow maps (see ../systems/Graphics), and it must be found exactly so after a visit. So tone mapping and the
// screen's colour space are the last node of this scene's own pipeline and never touch the renderer.
// Shadow maps are a switch on the renderer itself: `enter` takes it and `leave` puts it back, and the
// warm pass takes and gives it inside each draw, which is one synchronous call, so no picture of the
// page ever sees it changed.
//
// THE CAMERA is the page's too, and is never moved. The scene is drawn through a camera of its own
// that takes the place and the lens of the one it is handed, before every picture.
//
// WHAT A PROGRAM CAN DO HERE. Every number that arrives in a `world` item was clamped by the gate
// (./gate) and is clamped again as it is read. A node table (`post`, `backgroundNode`) was checked by
// the gate and is built by ./materials from the page's own three/tsl: no text of a program becomes
// shader source. What is left to a program is the block's own picture and the page's time: it may ask
// for the environment to be photographed again every frame, for the heaviest post chain its table
// affords and for a new set of lights whenever it likes, and each of those costs the visitor who
// stepped in frames. That is inside the bar for content (it may hang the tab). Outside the block the
// cost is bounded by the warm pass: one small picture a frame and one unit of new work in it, whatever
// the program sent (the units are listed at the warm pass). A program that never lets that pass come
// to its end is said to be `restless`, and the one who waits for it gives it up (./program).
//
// Sound is played with one AudioContext of the page, shared by every interior, through one gain node
// for each interior that is never above 1, and only between `enter` and `leave`.

import * as THREE from 'three/webgpu';
import { float, hash, length, mix, pass, reflector, screenUV, smoothstep, toneMapping, uniform, vec3, vec4, workingToColorSpace } from 'three/tsl';
import { bloom as bloomOf } from 'three/addons/tsl/display/BloomNode.js';
import { FOG, WORLD_NUMBERS } from './wire';
import type { Item, ReportKind, Tone } from './wire';
import { buildNode } from './materials';
import type { Alive } from './materials';
import type { Mirror } from './mirror';

export interface InteriorScene {
  /** The parts of Alive the scene provides, for createMirror. */
  readonly special: Pick<Alive, 'mirror' | 'sceneColor' | 'bloom'>;
  /**
   * Where the page hangs the people inside, in the block's frame. It is drawn with everything else
   * and the planar mirror shows it. It stands beside the mirror's root and not under it: what is in it is
   * never counted, admitted or freed here.
   */
  readonly people: THREE.Group;
  /**
   * The part of `people` for the others the program is told of, whom it may draw itself: `people` of the
   * world's numbers shows and hides this group, and nothing hides who hangs in `people` beside it.
   */
  readonly known: THREE.Group;
  /** Whether the visitor may fly inside: `fly` of the world's numbers. */
  readonly flies: boolean;
  /** Takes the mirror's groups. Call once, after createMirror. */
  attach(mirror: Mirror): void;
  /** The mirror hands these on: 'world', 'sound', 'voice' and their drops. */
  other(item: Item): void;
  /**
   * True once everything made so far has been through the warm pass: built, compiled, with the GPU,
   * and drawn once whole. It is as `warmStep` last found it: after new items were applied it is right
   * again only after the next `warmStep`. One thing is not waited for: other last steps for the
   * picture that a program sends again and again with no rest between (LAST_STEPS_REST).
   */
  readonly warm: boolean;
  /**
   * Once for each frame of the page while the visitor is not inside: does one unit of getting ready
   * and draws everything admitted so far into a tiny target, so that stepping in does not stall.
   */
  warmStep(camera: THREE.PerspectiveCamera): void;
  /** Says that the program has sent what it begins with (its `init` has returned). `restless` counts from here. */
  started(): void;
  /**
   * True when the warm pass has done more work for this interior than getting it ready takes (WORK),
   * counted from `started` and again from each time the interior was warm, and it is not warm: what
   * its program goes on sending undoes the work, or adds to it, faster than it is done. Never true
   * before `started`. It is as `warmStep` last found it.
   */
  readonly restless: boolean;
  enter(): void;
  leave(): void;
  render(camera: THREE.PerspectiveCamera): void | Promise<void>;
  resize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

/** The most texels of new texture handed to the GPU in one frame. One texture always goes, however large. */
const TEXELS_A_FRAME = 8_000_000;

/**
 * How long one frame's handing over of textures may take on the page's thread, in milliseconds, before
 * the next texture waits for the next frame. One texture always goes: a single one cannot be cut, and
 * a picture of 2048 x 2048 that came as a bitmap takes the browser 70 to 100 ms.
 */
const UPLOAD_MS = 4;

/**
 * How long a program must have left the picture's last steps alone before the warm pass builds
 * others it sends, in milliseconds. Others that come after such a rest are built by the next step.
 * Others that come sooner are sent in a hurry, and wait until the program has sent none for this
 * long: building them is the shaders and the targets of a whole chain (a glow is eight shaders), and
 * a program may send another table every frame. So the warm pass builds last steps twice in this
 * time at the most. The interior is not warm while it waits for the first ones sent in a hurry, which
 * is no longer than this. For more of them in a row it does not wait: a program that never leaves its
 * last steps alone has them built by the picture inside, each time it changes them.
 */
const LAST_STEPS_REST = 1000;

/**
 * How much the warm pass does for an interior that does not become warm before it calls it restless:
 * WORK steps of work, and WORK_A_LAYOUT more for each material on one layout of thing (`layoutOf`)
 * that the interior holds. A step of work is one that photographed the environment, handed textures
 * over or drew a picture; a step that waited for the driver, or in a tab that gets no frames, is
 * none. One pass through everything takes three steps for each material on one layout (one for each
 * kind of picture) and those for its textures, so this is about four passes and a thousand steps
 * more: a program that changes its lights a few times while its picture is got ready is not restless,
 * and one that changes them every frame is after about twenty seconds of frames.
 */
const WORK = 1024;
const WORK_A_LAYOUT = 12;

/**
 * The kinds of picture a material is drawn in, as bits. three builds a material's shader anew for
 * each, and the GPU compiles a pipeline for each: the scene from the visitor's eye, the scene as the
 * planar mirror shows it, and the shadow maps of the lights. The shadow maps are one kind, all lights
 * together: lights of one sort share a build, so it is one build, or two where a block's two lights
 * with shadows (LIMITS.shadowLights) are of two sorts, a spot and a sun.
 */
const MAIN = 1;
const MIRROR = 2;
const SHADOWS = 4;

/**
 * The most pipelines the page's interiors have the GPU compile in the background at one time. While so
 * many are out, the warm pass admits nothing new: a driver with a long queue holds up the page's own
 * frames.
 */
const MOST_COMPILING = 8;

/** How many pipelines the page's interiors asked for in the background and have not got back. */
let compiling = 0;
const cameBack = (): void => {
  compiling -= 1;
};

/**
 * Calls `draw` with every render pipeline that three makes meanwhile asked of the GPU in the
 * background, and says how many were asked for. Each counts in `compiling` until it is there or failed.
 *
 * This is the one place that leans on what three does not promise. Of three r187 it relies on this:
 *   - Every render pipeline is made by `renderer.backend.createRenderPipeline(renderObject, promises)`,
 *     looked up on the backend at each call. With `promises` null (every draw passes null) the WebGPU
 *     backend calls GPUDevice.createRenderPipeline, and the next frame waits for the driver. With an
 *     array it calls createRenderPipelineAsync instead and pushes one promise, which is resolved when
 *     the pipeline is there or has failed (three logs why) and is never rejected.
 *   - A draw whose pipeline is not there yet is left out of the picture (Pipelines.isReady) and is
 *     drawn by the first picture after it came. Nothing else of that draw is put off: its shader is
 *     built, its buffers and bindings are made.
 * three passes an array only from Renderer.compileAsync(), which is of no use here: it gets one render
 * target's own pipelines ready, while the mirror's picture and the shadow maps are still made by the
 * first real picture, all at once; and while it yields it leaves the renderer set to the target it
 * compiles for, so the page's own frames would be drawn into it.
 *
 * It throws if the backend has no such method: then three has changed, and this must be read again.
 *
 * On the WebGL 2 backend `draw` is called as it is, and a program is linked in the frame that first
 * draws it. That backend takes the same array, and where the browser has KHR_parallel_shader_compile
 * it asks the link's state once a frame until the link is done. A program deleted meanwhile (dropping
 * a material deletes it) answers that question with an error and never with "done", so three would
 * ask for ever and the pipeline would never count as back.
 */
function inBackground(renderer: THREE.WebGPURenderer, draw: () => void): number {
  const backend = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    createRenderPipeline?: (renderObject: unknown, promises: Promise<unknown>[] | null) => void;
  };
  const create = backend.createRenderPipeline;
  if (typeof create !== 'function' || create.length !== 2) {
    throw new Error('three has changed: the backend has no createRenderPipeline(renderObject, promises), which the warm pass of an interior needs (engine/sandbox/scene.ts, inBackground)');
  }
  if (backend.isWebGPUBackend !== true) {
    draw();
    return 0;
  }
  const own = Object.hasOwn(backend, 'createRenderPipeline');
  const asked: Promise<unknown>[] = [];
  backend.createRenderPipeline = (renderObject, promises) => create.call(backend, renderObject, promises ?? asked);
  try {
    draw();
  } finally {
    if (own) backend.createRenderPipeline = create;
    else delete backend.createRenderPipeline;
  }
  compiling += asked.length;
  for (const one of asked) one.then(cameBack, cameBack);
  return asked.length;
}

/**
 * The most glows one `post` table may ask for. Each is ten more pictures at falling sizes every frame,
 * and targets to hold them; the street uses one.
 */
const MAX_BLOOMS = 4;

/** Seconds over which an interior's sound comes and goes at the wall. */
const FADE = 0.15;

const TONES: Readonly<Record<Tone, THREE.ToneMapping>> = {
  none: THREE.NoToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
  reinhard: THREE.ReinhardToneMapping,
};

/** A node as this file handles one: three's typings for chained nodes are looser than what it builds. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

/** The page's one AudioContext for interiors. Made when the first sound is to be heard, and kept. */
let audio: AudioContext | null = null;
/** How many interiors are between `enter` and `leave` and have sound. The context sleeps when none is. */
let listening = 0;

/** A sound as the page holds it. */
interface Voice {
  sound: number;
  loop: boolean;
  gain: number;
  rate: number;
  /** While it is heard. */
  source: AudioBufferSourceNode | null;
  level: GainNode | null;
  /** A sound that is not a loop is heard once: after it ended or was cut off at the wall it stays silent. */
  done: boolean;
}

/** A drawn thing under the mirror's root as the warm pass sees it: its materials, and its layout (`layoutOf`). */
interface Thing {
  object: THREE.Object3D;
  materials: THREE.Material[];
  layout: string;
}

/** The materials in use under the mirror's root: for each, the layouts of the things it is on, and whether one of those things casts a shadow. */
type Uses = Map<THREE.Material, Map<string, boolean>>;

/** A unit of the warm pass that admitted a material: on which layout, to which kind of picture, and whether the material was in no picture before. */
interface Unit {
  material: THREE.Material;
  layout: string;
  kind: number;
  first: boolean;
}

const clamp = (value: unknown, low: number, high: number, standard: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : standard;

/**
 * Makes the scene of one interior. `renderer` is the page's, initialised. `report` takes what the scene
 * refused or could not do, for the program's author (it goes down the wire as a `report`). `spare` is a
 * person who is nobody, drawn as those in `people` will be: the warm pass builds what they are drawn
 * with, and no picture inside shows it. Whoever made it frees it after `dispose`.
 */
export function createInteriorScene(
  renderer: THREE.WebGPURenderer,
  report: (kind: ReportKind, about: number, message: string) => void,
  spare?: THREE.Object3D,
): InteriorScene {
  const scene = new THREE.Scene();
  scene.name = 'interior';
  scene.background = new THREE.Color(0, 0, 0);
  // The environment is photographed from a scene of its own, so that nothing of it is in the picture.
  const envScene = new THREE.Scene();
  envScene.name = 'interior environment';
  envScene.background = new THREE.Color(0, 0, 0);
  const people = new THREE.Group();
  people.name = 'people';
  const known = new THREE.Group();
  known.name = 'known people';
  scene.add(people.add(known));
  let mirror: Mirror | undefined;
  let disposed = false;

  // ---------- the picture ----------
  // One pipeline for as long as the interior lives, and the warm pass draws with it too: a pipeline
  // of the GPU is built for the targets it draws into, so only what was drawn this way is ready.
  const eye = new THREE.PerspectiveCamera();
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  const scenePass = pass(scene, eye);
  const sceneColor: AnyNode = scenePass.getTextureNode('output');
  const exposure = uniform(1);
  const vignette = uniform(0);
  const grain = uniform(0);
  const clock = uniform(0);
  const small = new THREE.RenderTarget(8, 8);

  /** The world's settings as last sent, clamped. Before any are sent they are the defaults of the wire. */
  const world = {
    tone: 'none' as Tone,
    shadows: true,
    environmentIntensity: 1,
    envBlur: WORLD_NUMBERS.envBlur[2],
    bloom: [0, 0.5, 1] as [strength: number, radius: number, threshold: number],
    /** The `env` number last sent, and the one the environment was last photographed for. */
    env: 0,
    photographed: 0,
    /** The tables last sent, as text, to tell a new one from the same one sent again. */
    post: 'null',
    background: 'null',
  };
  let postTable: Extract<Item, { k: 'world' }>['post'] = null;
  /** The glows of the picture's last steps as built: they hold targets and are freed when it is built anew. */
  let blooms: AnyNode[] = [];
  /** The glow by the numbers, while it is in the picture. */
  let plainBloom: AnyNode = null;
  /** What the last steps were built for. They are built anew when this changes. */
  let outputKey = '';
  /** What the settings as last sent want the last steps built for. */
  const outputWanted = (): string => `${world.tone}|${world.post}|${postTable === null && world.bloom[0] > 0}`;
  /**
   * `outputWanted` as a step of the warm pass last found it, when it found it changed, and how many
   * times running it has found it changed sooner than LAST_STEPS_REST after the time before.
   */
  let wanted = outputWanted();
  let wantedAt = -Infinity;
  let hasty = 0;
  /** Which kind of table is being built right now: `sceneColor` and `bloom` are for 'post' only, `mirror` for surfaces only. */
  let building: 'post' | 'background' | null = null;

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * The picture's last steps: the scene's colour (or the program's own `post`), the glow, vignette and
   * grain by the numbers, then tone mapping and the screen's colour space, which the page's renderer
   * leaves to this node. Built anew only when its shape changes; the numbers are uniforms. Says whether
   * it built them anew: then the next picture builds their shaders.
   */
  function buildOutput(): boolean {
    const glow = postTable === null && world.bloom[0] > 0;
    const key = outputWanted();
    if (key === outputKey) {
      if (plainBloom) {
        plainBloom.strength.value = world.bloom[0];
        plainBloom.radius.value = world.bloom[1];
        plainBloom.threshold.value = world.bloom[2];
      }
      return false;
    }
    outputKey = key;
    for (const one of blooms) one.dispose();
    blooms = [];
    plainBloom = null;
    let graded: AnyNode = null;
    if (postTable !== null && mirror) {
      building = 'post';
      try {
        graded = buildNode(postTable, mirror.alive, 'post');
      } catch (error) {
        report('material-failed', 0, `post: ${message(error)}`);
      } finally {
        building = null;
      }
    }
    if (graded === null) {
      graded = sceneColor;
      if (glow) {
        plainBloom = bloomOf(sceneColor, world.bloom[0], world.bloom[1], world.bloom[2]);
        blooms.push(plainBloom);
        graded = sceneColor.add(plainBloom);
      }
    }
    const edge = smoothstep(1.05, 0.35, length(screenUV.sub(0.5)).mul(1.25));
    const speckle = hash(screenUV.x.mul(1913.7).add(screenUV.y.mul(7919.3)).add(clock.mul(60))).sub(0.5).mul(grain);
    const finished = vec3(graded).mul(mix(float(1), edge, vignette)).add(speckle);
    pipeline.outputNode = workingToColorSpace(toneMapping(TONES[world.tone], exposure, vec4(finished, 1)), THREE.SRGBColorSpace);
    pipeline.needsUpdate = true;
    return true;
  }

  // ---------- the planar mirror ----------
  let reflection: AnyNode = null;
  let mirrorY = 0;

  const special: InteriorScene['special'] = {
    mirror(y, resolution, distort) {
      if (building !== null) throw new Error('mirror() is for a surface, not for the background or the final colour');
      const height = clamp(y, -10_000, 10_000, 0);
      if (reflection === null) {
        mirrorY = height;
        reflection = reflector({ resolutionScale: clamp(resolution, 1 / 16, 1, 0.5) });
        // three's reflector faces +Z; turned it faces up.
        reflection.target.rotateX(-Math.PI / 2);
        reflection.target.position.y = height;
        scene.add(reflection.target);
      } else if (height !== mirrorY) {
        report('limit', 0, `a block has one mirror, and it lies at y = ${mirrorY}: the mirror asked for at y = ${height} shows that one`);
      }
      // Read at the pixel's own place on the screen, moved by what the surface says. Each reading is a
      // node of its own over the one picture.
      return distort ? reflection.sample(reflection.uvNode.add(distort)) : reflection;
    },
    sceneColor() {
      if (building !== 'post') throw new Error('sceneColor is for the final colour only');
      return sceneColor;
    },
    bloom(node, strength, radius, threshold) {
      if (building !== 'post') throw new Error('bloom() is for the final colour only');
      if (blooms.length >= MAX_BLOOMS) {
        report('limit', 0, `the final colour may hold ${MAX_BLOOMS} glows: one more shows the last of them`);
        return blooms[blooms.length - 1];
      }
      const one = bloomOf(node as AnyNode, clamp(strength, 0, 3, 1), clamp(radius, 0, 1, 0.5), clamp(threshold, 0, 100, 1));
      blooms.push(one);
      return one;
    },
  };

  // ---------- the world's settings ----------
  let fogKind = 0;
  let envTarget: THREE.RenderTarget | null = null;
  let pmrem: THREE.PMREMGenerator | null = null;
  let flies = true;

  function setWorld(item: Extract<Item, { k: 'world' }>): void {
    const num = (name: string): number => {
      const [low, high, standard] = WORLD_NUMBERS[name];
      return clamp(item.num?.[name], low, high, standard);
    };
    exposure.value = num('exposure');
    vignette.value = num('vignette');
    grain.value = num('grain');
    world.bloom = [num('bloomStrength'), num('bloomRadius'), num('bloomThreshold')];
    world.tone = Object.hasOwn(TONES, item.tone) ? item.tone : 'none';
    world.environmentIntensity = num('environmentIntensity');
    scene.environmentIntensity = world.environmentIntensity;
    world.envBlur = num('envBlur');
    world.shadows = num('shadows') >= 0.5;
    if (entered) renderer.shadowMap.enabled = world.shadows;
    known.visible = num('people') >= 0.5;
    flies = num('fly') >= 0.5;

    (scene.background as THREE.Color).setRGB(clamp(item.background?.[0], 0, 1000, 0), clamp(item.background?.[1], 0, 1000, 0), clamp(item.background?.[2], 0, 1000, 0));
    (envScene.background as THREE.Color).setRGB(clamp(item.envBackground?.[0], 0, 1000, 0), clamp(item.envBackground?.[1], 0, 1000, 0), clamp(item.envBackground?.[2], 0, 1000, 0));

    const background = JSON.stringify(item.backgroundNode ?? null);
    if (background !== world.background) {
      world.background = background;
      scene.backgroundNode = null;
      if (item.backgroundNode && mirror) {
        building = 'background';
        try {
          scene.backgroundNode = buildNode(item.backgroundNode, mirror.alive, 'background');
        } catch (error) {
          report('material-failed', 0, `background: ${message(error)}`);
        } finally {
          building = null;
        }
      }
    }

    // A fog that comes, goes or changes its kind changes every material's shader; its numbers do not.
    const fog = item.fog;
    const kind = fog && (fog[FOG.KIND] === 1 || fog[FOG.KIND] === 2) ? fog[FOG.KIND] : 0;
    if (kind !== fogKind) {
      fogKind = kind;
      scene.fog = kind === 1 ? new THREE.Fog(0, 1, 1000) : kind === 2 ? new THREE.FogExp2(0, 0) : null;
      rebuilt = true;
    }
    if (fog && scene.fog) {
      scene.fog.color.setRGB(clamp(fog[FOG.R], 0, 1000, 0), clamp(fog[FOG.G], 0, 1000, 0), clamp(fog[FOG.B], 0, 1000, 0));
      if (scene.fog instanceof THREE.Fog) {
        scene.fog.near = clamp(fog[FOG.A], 0, 100_000, 1);
        scene.fog.far = clamp(fog[FOG.B_FAR], 0, 100_000, 1000);
      } else {
        scene.fog.density = clamp(fog[FOG.A], 0, 100, 0);
      }
    }

    world.env = clamp(item.env, 0, Number.MAX_SAFE_INTEGER, 0);
    const post = JSON.stringify(item.post ?? null);
    if (post !== world.post) {
      world.post = post;
      postTable = item.post ?? null;
    }
    settled = false;
  }

  /**
   * Photographs the environment, if the program asked for another. It is taken from the origin, of the
   * objects under the mirror's `envRoot` with `envBackground` behind them. One call of the renderer,
   * tens of milliseconds: its pipelines are waited for, since a thing left out of this picture would be
   * missing from every reflection.
   */
  function photograph(): void {
    if (world.env === world.photographed || !mirror) return;
    world.photographed = world.env;
    const had = envTarget !== null;
    const old = envTarget;
    envTarget = null;
    if (world.env !== 0) {
      // The environment's materials are in this photograph whole, so they do not wait their turn.
      // One that is also on a thing under the root is admitted there layout by layout, as any other.
      mirror.envRoot.traverse((object: THREE.Object3D) => {
        for (const material of materialsOf(object)) {
          material.visible = true;
          const at = pending.indexOf(material);
          if (at >= 0) pending.splice(at, 1);
        }
      });
      const target = renderer.getRenderTarget();
      try {
        pmrem ??= new THREE.PMREMGenerator(renderer);
        envTarget = pmrem.fromScene(envScene, world.envBlur);
      } catch (error) {
        report('material-failed', 0, `environment: ${message(error)}`);
      } finally {
        renderer.setRenderTarget(target);
      }
    }
    scene.environment = envTarget ? envTarget.texture : null;
    old?.dispose();
    // Every lit material reads the environment: with another one three builds them all anew.
    if (had || envTarget !== null) rebuilt = true;
  }

  // ---------- getting ready: THE WARM PASS ----------
  // three makes what a picture needs in the picture that first draws it. For a material that is its
  // shader, built from the material's nodes on the page's thread (about 20 ms for a lit one, 1 ms for
  // a plain one), and the GPU's pipeline for it, compiled by the driver. Both are made anew for each
  // kind of picture the material is in: the scene from the eye, the mirror's picture, the shadow maps.
  // A visitor who steps into a block of fifty materials would wait seconds for the first picture.
  //
  // And three builds a shader not for a material but for a material on things of one LAYOUT
  // (`layoutOf`: the geometry's attributes by name and size, instances, received shadows), so one
  // material on three hundred things with attributes of other names is three hundred shaders.
  //
  // So the interior is drawn before anybody steps in: once a frame, into a target of 8 x 8, with this
  // scene's own pipeline, and a piece at a time. A frame does ONE UNIT of new work, and only if fewer
  // than MOST_COMPILING pipelines are out with the driver. A unit is one of:
  //   - the environment photographed (`photograph`);
  //   - the picture's last steps, when the program sent others and had left them alone for
  //     LAST_STEPS_REST before, or has by now (`buildOutput`): their shaders are built in this
  //     frame's picture;
  //   - textures of the next material handed to the GPU, as many as fit a frame (`admit`);
  //   - one material, on the things of one layout, admitted to one kind of picture (`admit`): its
  //     shader for that layout and kind is built in this frame's picture (one shader; for the shadow
  //     maps of lights of two sorts, two), and its pipeline is asked for in the background
  //     (`inBackground`);
  //   - one part of the spare person, admitted to one kind of picture likewise (`admitSpare`), once
  //     nothing of the program's is left to admit: what the other people are drawn with.
  // A material the mirror made is hidden (Material.visible, which nothing of the wire sets) until it is
  // admitted to the main picture with the first of its layouts. After that the same layout is
  // admitted to the mirror's picture and to the shadow maps, then its other layouts to each kind, one
  // a frame. `stage` leaves a thing out of every picture of a kind that its material and layout are
  // not admitted to yet. A unit for a kind of picture that is not drawn (no mirror in sight, no light
  // with a shadow, a layout on which nothing casts one) waits without holding the interior up, and is
  // done when that picture comes.
  //
  // The interior is warm when nothing is left to admit, the last steps are those the program last
  // sent (or it goes on sending others in a hurry, see LAST_STEPS_REST), no pipeline is out, a picture
  // was drawn after the last one came back (a draw whose pipeline is still out is left out of its
  // picture), and the GPU has done that picture's work.
  //
  // A light that comes or goes, a fog that comes, goes or changes its kind, and another environment
  // have three build every shader anew, so they SET THE PASS BACK: everything admitted is taken out
  // and admitted again, unit by unit. A program can do that for ever, as it can send new materials or
  // other things for ever, and its interior is never warm then. So that nobody waits for such a
  // program without end, the pass counts its steps of work since `started` or since the interior was
  // last warm, and when they are more than getting an interior ready takes (WORK) it says so
  // (`restless`). It goes on with a unit a frame all the same.
  //
  // WHAT IT IS NOT. Inside, nothing is spread: `render` admits one material a picture, on all its
  // layouts and to every kind at once, waits for its pipelines, and builds other last steps the moment
  // they come. What three makes for the screen itself (the last steps drawn to the canvas, and the
  // glow's two quads that three sets up again with them) is made by the first picture inside: about
  // 3 ms. An object the program shows later with a geometry not drawn before has its buffers made then.

  /** The materials not yet in any picture, in the order they came. */
  const pending: THREE.Material[] = [];
  /**
   * For each material the mirror made, the kinds of picture (MAIN, MIRROR, SHADOWS) it is admitted to,
   * by the layout of the things it is on. One with no layout in the main picture yet is hidden
   * (`Material.visible`) and waits in `pending`, but for one of the environment's (`photograph`).
   */
  const shown = new Map<THREE.Material, Map<string, number>>();
  /** The layouts of geometries, each found once: a geometry's attributes are set when it is made. */
  const layouts = new WeakMap<THREE.BufferGeometry, string>();
  /** The textures each material reads, found once when they are first asked for. */
  const reads = new WeakMap<THREE.Material, THREE.Texture[]>();
  const uploaded = new WeakSet<THREE.Texture>();
  /** True when something made three build every material anew (lights, fog, the environment): outside, they are admitted unit by unit again. */
  let rebuilt = false;
  let lightsVersion = -1;
  /** What the tree under the mirror's root held when it was last drawn. */
  let drawnTree = '';
  /** True while a warm picture is drawn: then `stage` hides what is not admitted. */
  let warming = false;
  /** The kinds of picture three has drawn of the scene in the warm picture being drawn, and in the last one. */
  let drew = 0;
  let seen = 0;
  /** The things under the root while a warm picture is drawn. */
  let things: Thing[] = [];
  /** What `stage` hid for each picture of the scene now being drawn, the innermost last. */
  const hid: THREE.Object3D[][] = [];
  /** True when the last warm picture was drawn with no pipeline out: it left nothing out. */
  let whole = false;
  /** False while something is still to be drawn, built or handed to the GPU. */
  let settled = false;
  /** True once the GPU has done all the work of the last warm picture. */
  let flushed = true;
  let flushes = 0;
  /** True once `started` was called, the steps of work done since then or since the interior was last warm, and how many materials on layouts it held at the last step. */
  let counting = false;
  let spent = 0;
  let held = 0;
  let entered = false;
  /** The drawn parts of the spare person, each with the kinds of picture it is admitted to. They are in warm pictures only. */
  const spares = new Map<THREE.Object3D, number>();
  spare?.traverse((part) => {
    part.visible = true;
    part.frustumCulled = false;
    if (materialsOf(part).length > 0) spares.set(part, 0);
  });
  const forgetSpares = (): void => {
    for (const part of spares.keys()) spares.set(part, 0);
  };
  /** What `enter` took of the renderer, to put back in `leave`. */
  let kept: { enabled: boolean; type: THREE.ShadowMapType } | null = null;

  /**
   * Before three draws a picture of the scene inside a warm picture: notes which kind it is, and hides
   * the things whose material is not yet admitted to that kind on their layout. three calls this for
   * every picture, also for the mirror's and for each shadow map, which it draws from inside the main
   * one; `unstage` shows them again when that picture is done. The things are hidden and no material
   * is touched: three hides one itself (the one that reads the mirror, while the mirror's picture is
   * drawn). The mirror hangs every thing under the root itself, so a hidden thing hides no other.
   * Outside a warm picture it does nothing.
   */
  function stage(camera: THREE.Camera): void {
    if (!warming) return;
    // The shadow maps are drawn with a material of three's in place of every other; the main picture is drawn through `eye`.
    const kind = scene.overrideMaterial !== null ? SHADOWS : camera === eye ? MAIN : MIRROR;
    drew |= kind;
    for (const [part, kinds] of spares) part.visible = (kinds & kind) !== 0;
    const mine: THREE.Object3D[] = [];
    for (const { object, materials, layout } of things) {
      if (!object.visible) continue;
      let admitted = true;
      for (const material of materials) {
        // A material that is not the mirror's is in every picture.
        const kinds = shown.get(material);
        if (kinds !== undefined && ((kinds.get(layout) ?? 0) & kind) === 0) admitted = false;
      }
      if (admitted) continue;
      object.visible = false;
      mine.push(object);
    }
    hid.push(mine);
  }
  function unstage(): void {
    if (!warming) return;
    for (const object of hid.pop() ?? []) object.visible = true;
  }
  scene.onBeforeRender = (_renderer: unknown, _scene: unknown, camera: THREE.Camera) => stage(camera);
  scene.onAfterRender = unstage;

  function materialsOf(object: THREE.Object3D): THREE.Material[] {
    const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return [];
    return Array.isArray(material) ? material : [material];
  }

  /**
   * The layout of a thing: what three builds a shader for beside the thing's material and the kind of
   * picture. That is the names, sizes and normalising of its geometry's attributes, whether it is
   * drawn in instances and whether those have colours of their own, and whether it receives shadows
   * (three r187, RenderObject.getMaterialCacheKey). What kind of thing it is (a mesh, points, a line)
   * is in it too: the GPU's pipeline is made for that. Things of one material and one layout share a
   * shader, and a program may give every thing a layout of its own. Should three tell things apart by
   * more than this, a unit builds more than one shader; nothing else leans on it.
   */
  function layoutOf(object: THREE.Object3D): string {
    const thing = object as THREE.InstancedMesh;
    const geometry = thing.geometry as THREE.BufferGeometry | undefined;
    let attributes = geometry ? layouts.get(geometry) : '';
    if (attributes === undefined) {
      attributes = Object.keys(geometry!.attributes).sort().map((name) => {
        const attribute = geometry!.attributes[name];
        return `${name} ${attribute.itemSize}${attribute.normalized ? 'n' : ''}`;
      }).join(',');
      layouts.set(geometry!, attributes);
    }
    return `${object.type} ${thing.isInstancedMesh ? (thing.instanceColor ? 'ic' : 'i') : '-'}${object.receiveShadow ? 's' : '-'} ${attributes}`;
  }

  /** The textures a material reads, to hand to the GPU before it is drawn: found by walking its nodes, each once (a table's entries share inputs, and a walk that follows every path would never end). */
  function texturesOf(material: THREE.Material): THREE.Texture[] {
    const known = reads.get(material);
    if (known) return known;
    const met = new Set<object>();
    const textures = new Set<THREE.Texture>();
    const stack: AnyNode[] = [];
    const take = (value: unknown): void => {
      if (value === null || typeof value !== 'object' || met.has(value)) return;
      met.add(value);
      if ((value as THREE.Texture).isTexture) textures.add(value as THREE.Texture);
      else if ((value as THREE.Node).isNode) stack.push(value);
    };
    for (const name of Object.getOwnPropertyNames(material)) take((material as unknown as Record<string, unknown>)[name]);
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.isTextureNode) take(node.value);
      for (const child of node.getChildren()) take(child);
    }
    // What the renderer draws into is its own (the mirror's picture is), and a texture with no picture has nothing to hand over.
    const found = [...textures].filter((texture) => !(texture as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture && texture.image);
    reads.set(material, found);
    return found;
  }

  /** Takes the materials the mirror made since the last frame, and hides them until they are admitted. */
  function intake(): void {
    if (!mirror) return;
    for (const material of mirror.takeNewMaterials()) {
      if (shown.has(material)) continue;
      material.visible = false;
      shown.set(material, new Map());
      pending.push(material);
      const forget = (): void => {
        material.removeEventListener('dispose', forget);
        shown.delete(material);
        const at = pending.indexOf(material);
        if (at >= 0) pending.splice(at, 1);
      };
      material.addEventListener('dispose', forget);
      settled = false;
    }
    if (mirror.lightsVersion !== lightsVersion) {
      if (lightsVersion !== -1) rebuilt = true;
      lightsVersion = mirror.lightsVersion;
      settled = false;
    }
  }

  /**
   * What is under the mirror's root: the things that are drawn; the materials in use, each with the
   * layouts of the things it is on and whether one of those things casts a shadow; and a number that
   * changes when the tree does.
   */
  function tree(): { found: Thing[]; uses: Uses; shape: string } {
    const found: Thing[] = [];
    const uses: Uses = new Map();
    let count = 0;
    let sum = 0;
    mirror!.root.traverse((object: THREE.Object3D) => {
      const materials = materialsOf(object);
      if (materials.length === 0) return;
      const layout = layoutOf(object);
      found.push({ object, materials, layout });
      count += 1;
      sum = (Math.imul(sum, 31) + object.id * 7 + ((object as THREE.Mesh).geometry?.id ?? 0) * 3) | 0;
      for (const material of materials) {
        let on = uses.get(material);
        if (!on) uses.set(material, (on = new Map()));
        on.set(layout, on.get(layout) === true || object.castShadow);
        sum = (sum + material.id) | 0;
      }
    });
    return { found, uses, shape: `${count}:${sum}:${lightsVersion}` };
  }

  /** Takes every admitted material out of every picture again, to be admitted unit by unit. Outside only: inside, the picture would lose its things. */
  function hideAll(uses: Uses): void {
    for (const material of uses.keys()) {
      const kinds = shown.get(material);
      // Not the mirror's, or waiting already.
      if (!kinds || !material.visible) continue;
      kinds.clear();
      material.visible = false;
      pending.push(material);
    }
  }

  /**
   * Does the next unit for a material that something under the root uses, and says what it did:
   * the material, the layout and the kind of picture it was admitted to, 'textures' (textures went
   * to the GPU and took the frame's share: nothing is admitted with them), or null (no unit can be
   * done now).
   *
   * A material already in the main picture comes first: each of its layouts goes to the main picture,
   * then to the other kinds of picture that the last warm picture drew and that the layout is in.
   * Then the next material in no picture yet: its textures go to the GPU, until UPLOAD_MS have passed
   * or TEXELS_A_FRAME texels went, and once all are there it joins the main picture with the first of
   * its layouts. `inside` admits to the main picture only, and with it on every layout and to every
   * kind at once, since nothing is staged there; the other kinds are noted by the warm pass after `leave`.
   */
  function admit(uses: Uses, inside: boolean): Unit | 'textures' | null {
    if (!inside) {
      for (const [material, on] of uses) {
        const kinds = shown.get(material);
        // Not the mirror's, or in no picture yet: that one waits its turn below.
        if (!kinds || !material.visible) continue;
        for (const [layout, casts] of on) {
          const has = kinds.get(layout) ?? 0;
          const kind = (has & MAIN) === 0 ? MAIN : (seen & MIRROR) !== 0 && (has & MIRROR) === 0 ? MIRROR : (seen & SHADOWS) !== 0 && (has & SHADOWS) === 0 && casts ? SHADOWS : 0;
          if (kind === 0) continue;
          kinds.set(layout, has | kind);
          return { material, layout, kind, first: false };
        }
      }
    }
    const next = pending.find((material) => uses.has(material));
    if (!next) return null;
    const began = performance.now();
    let texels = 0;
    for (const texture of texturesOf(next)) {
      if (uploaded.has(texture)) continue;
      const image = texture.image as { width?: number; height?: number };
      const size = (Number(image.width) || 0) * (Number(image.height) || 0) * (texture.generateMipmaps ? 4 / 3 : 1);
      if (texels > 0 && (texels + size > TEXELS_A_FRAME || performance.now() - began >= UPLOAD_MS)) return 'textures';
      try {
        renderer.initTexture(texture);
      } catch (error) {
        // The material is drawn all the same, and three says what is wrong with its texture then.
        console.warn('an interior’s texture could not be handed to the GPU ahead of its material', error);
      }
      uploaded.add(texture);
      texels += size;
    }
    // Textures that took a frame's share are a unit by themselves: the material joins in the frame after them.
    if (texels > TEXELS_A_FRAME || (texels > 0 && performance.now() - began >= UPLOAD_MS)) return 'textures';
    pending.splice(pending.indexOf(next), 1);
    next.visible = true;
    const [first, ...others] = uses.get(next)!.keys();
    const kinds = new Map([[first, MAIN]]);
    if (inside) for (const layout of others) kinds.set(layout, MAIN);
    shown.set(next, kinds);
    return { material: next, layout: first, kind: MAIN, first: true };
  }

  /** Admits the next part of the spare person to a kind of picture, and says which: to the main picture first, then to the mirror's if the last warm picture drew one. Null when none is left. */
  function admitSpare(): { part: THREE.Object3D; kind: number } | null {
    for (const kind of [MAIN, seen & MIRROR]) {
      for (const [part, kinds] of spares) {
        if ((kinds & kind) === kind) continue;
        spares.set(part, kinds | kind);
        return { part, kind };
      }
    }
    return null;
  }

  /** Takes the place and the lens of the page's camera. */
  function sight(camera: THREE.PerspectiveCamera): void {
    camera.updateWorldMatrix(true, false);
    camera.matrixWorld.decompose(eye.position, eye.quaternion, eye.scale);
    eye.near = camera.near;
    eye.far = camera.far;
    eye.fov = camera.fov;
    eye.aspect = camera.aspect;
    eye.projectionMatrix.copy(camera.projectionMatrix);
    eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    eye.updateMatrixWorld(true);
  }

  function warmStep(camera: THREE.PerspectiveCamera): void {
    if (!mirror || disposed || entered) return;
    intake();
    // Other last steps than those built are due at once, or when the program has left them alone.
    const now = performance.now();
    if (outputWanted() !== wanted) {
      hasty = now - wantedAt >= LAST_STEPS_REST ? 0 : hasty + 1;
      wanted = outputWanted();
      wantedAt = now;
    }
    const others = wanted !== outputKey;
    const due = others && (hasty === 0 || now - wantedAt >= LAST_STEPS_REST);
    if (due) settled = false;
    if (settled) return;
    // The environment is one unit, and it is photographed whole: its pipelines are waited for.
    if (world.env !== world.photographed) {
      photograph();
      spent += 1;
      return;
    }
    // The driver has enough to do.
    if (compiling >= MOST_COMPILING) return;
    // The same last steps take their numbers; others that are not due yet are left unbuilt.
    const lastSteps = (due || !others) && buildOutput();
    const { found, uses, shape } = tree();
    held = 0;
    for (const on of uses.values()) held += on.size;
    if (rebuilt) {
      rebuilt = false;
      hideAll(uses);
      forgetSpares();
    }
    // Other last steps are this frame's unit: nothing is admitted beside them.
    const unit = lastSteps ? null : admit(uses, false);
    if (unit === 'textures') {
      spent += 1;
      return;
    }
    const person = lastSteps || unit !== null ? null : admitSpare();
    if (!lastSteps && unit === null && person === null && shape === drawnTree) {
      if (whole) {
        // Nothing is left but last steps not due yet. The first sent in a hurry are waited for, no
        // longer than LAST_STEPS_REST; a program that goes on sending them in a hurry is not.
        if (others && !due && hasty === 1) return;
        settled = true;
        spent = 0;
        return;
      }
      // The last picture left out what was still compiling: it is drawn again when all of that is back.
      if (compiling > 0) return;
    }

    // The picture, as a visitor inside would get it, but of everything admitted: nothing culled,
    // nothing hidden by the program (it may show it later), and the mirror drawn wherever the camera
    // stands.
    const culled: THREE.Object3D[] = [];
    const hidden: THREE.Object3D[] = [];
    mirror.root.traverse((object: THREE.Object3D) => {
      if ((object as THREE.Light).isLight) return;
      if (object.frustumCulled) {
        culled.push(object);
        object.frustumCulled = false;
      }
      if (!object.visible) {
        hidden.push(object);
        object.visible = true;
      }
    });
    if (reflection !== null) reflection.reflector.forceUpdate = true;
    const target = renderer.getRenderTarget();
    const shadows = renderer.shadowMap.enabled;
    const type = renderer.shadowMap.type;
    drew = 0;
    things = found;
    warming = true;
    if (spare) scene.add(spare);
    try {
      renderer.shadowMap.enabled = world.shadows;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.setRenderTarget(small);
      sight(camera);
      inBackground(renderer, () => pipeline.render());
    } finally {
      warming = false;
      things = [];
      if (spare) scene.remove(spare);
      // A picture that threw leaves its hidden things in `hid`.
      for (const mine of hid.splice(0)) for (const object of mine) object.visible = true;
      renderer.setRenderTarget(target);
      renderer.shadowMap.enabled = shadows;
      renderer.shadowMap.type = type;
      for (const object of culled) object.frustumCulled = true;
      for (const object of hidden) object.visible = false;
    }
    // A unit counts only if its kind of picture was drawn: otherwise it is taken back, to be done later.
    // three draws the scene once for each frame it counts itself, so a second step within one frame
    // (and every step in a tab that gets no frames) draws nothing at all.
    const kinds = unit === null ? undefined : shown.get(unit.material);
    if (unit !== null && kinds !== undefined && (drew & unit.kind) === 0) {
      if (unit.first) {
        kinds.clear();
        unit.material.visible = false;
        pending.unshift(unit.material);
      } else kinds.set(unit.layout, (kinds.get(unit.layout) ?? 0) & ~unit.kind);
    }
    if (person !== null && (drew & person.kind) === 0) spares.set(person.part, spares.get(person.part)! & ~person.kind);
    if ((drew & MAIN) === 0) return;
    spent += 1;
    seen = drew;
    drawnTree = shape;
    whole = compiling === 0;
    // The GPU does what it was asked for after the call returns: the interior is ready when that is done.
    flushed = false;
    const mine = (flushes += 1);
    const done = (): void => {
      if (mine === flushes) flushed = true;
    };
    const device = (renderer.backend as unknown as { device?: { queue: { onSubmittedWorkDone(): Promise<unknown> } } }).device;
    if (device) device.queue.onSubmittedWorkDone().then(done, done);
    else done();
  }

  // ---------- sound ----------
  const sounds = new Map<number, AudioBuffer>();
  const voices = new Map<number, Voice>();
  let master: GainNode | null = null;
  let hears = false;

  /** A browser holds sound until the visitor has touched the page: asked again at their next click or key, and never said. */
  function wake(): void {
    if (audio && audio.state !== 'running') audio.resume().catch(() => {});
    if (audio?.state === 'running') unlisten();
  }
  function listen(): void {
    window.addEventListener('pointerdown', wake, { capture: true, passive: true });
    window.addEventListener('keydown', wake, { capture: true, passive: true });
  }
  function unlisten(): void {
    window.removeEventListener('pointerdown', wake, { capture: true });
    window.removeEventListener('keydown', wake, { capture: true });
  }

  /** Starts one voice, if the visitor is inside and it is to be heard. */
  function start(voice: Voice): void {
    if (!entered || voice.source || voice.done) return;
    const buffer = sounds.get(voice.sound);
    if (!buffer) return;
    try {
      audio ??= new AudioContext();
      if (!master) {
        master = audio.createGain();
        master.gain.value = 0;
        master.connect(audio.destination);
      }
      if (!hears) {
        hears = true;
        listening += 1;
        listen();
        wake();
        master.gain.cancelScheduledValues(audio.currentTime);
        master.gain.setTargetAtTime(1, audio.currentTime, FADE);
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.loop = voice.loop;
      source.playbackRate.value = voice.rate;
      const level = audio.createGain();
      level.gain.value = voice.gain;
      source.connect(level).connect(master);
      source.onended = () => {
        if (voice.source !== source) return;
        voice.source = null;
        voice.level = null;
        voice.done = !voice.loop;
        level.disconnect();
      };
      source.start();
      voice.source = source;
      voice.level = level;
    } catch {
      // No sound on this device: the interior is drawn without it.
    }
  }

  /** Stops one voice at once, or after the fade at the wall. */
  function stop(voice: Voice, after = 0): void {
    const { source, level } = voice;
    if (!source) return;
    voice.source = null;
    voice.level = null;
    if (!voice.loop) voice.done = true;
    source.onended = () => level?.disconnect();
    try {
      source.stop(audio ? audio.currentTime + after : 0);
    } catch {
      // It had not started.
    }
  }

  /** The visitor stepped out, or the interior goes: everything falls silent, and the context sleeps if no interior is heard. */
  function silence(): void {
    for (const voice of voices.values()) stop(voice, FADE * 4);
    if (!hears) return;
    hears = false;
    listening -= 1;
    unlisten();
    if (audio && master) {
      master.gain.cancelScheduledValues(audio.currentTime);
      master.gain.setTargetAtTime(0, audio.currentTime, FADE);
      const context = audio;
      setTimeout(() => {
        if (listening === 0 && context.state === 'running') context.suspend().catch(() => {});
      }, FADE * 6000);
    }
  }

  function setSound(item: Extract<Item, { k: 'sound' }>): void {
    const channels = Array.isArray(item.channels) ? item.channels.slice(0, 2) : [];
    const samples = channels[0]?.length ?? 0;
    if (samples === 0 || channels.some((channel) => !(channel instanceof Float32Array) || channel.length !== samples)) return;
    try {
      const buffer = new AudioBuffer({ length: samples, numberOfChannels: channels.length, sampleRate: clamp(item.rate, 8000, 96_000, 48_000) });
      channels.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index));
      sounds.set(item.id, buffer);
    } catch (error) {
      report('limit', item.id, `this sound cannot be played here: ${message(error)}`);
    }
  }

  function setVoice(item: Extract<Item, { k: 'voice' }>): void {
    const gain = clamp(item.gain, 0, 1, 1);
    const rate = clamp(item.rate, 0.25, 4, 1);
    const voice = voices.get(item.id);
    // The same voice sent again changes how loud and how fast it is.
    if (voice && voice.sound === item.sound && voice.loop === (item.loop === true)) {
      voice.gain = gain;
      voice.rate = rate;
      if (audio && voice.level && voice.source) {
        voice.level.gain.setTargetAtTime(gain, audio.currentTime, 0.02);
        voice.source.playbackRate.setTargetAtTime(rate, audio.currentTime, 0.02);
      }
      return;
    }
    if (voice) stop(voice);
    const made: Voice = { sound: item.sound, loop: item.loop === true, gain, rate, source: null, level: null, done: false };
    voices.set(item.id, made);
    start(made);
  }

  return {
    special,
    people,
    known,
    get flies() {
      return flies;
    },

    attach(to) {
      if (mirror) throw new Error('the scene has its mirror already');
      mirror = to;
      scene.add(to.root);
      envScene.add(to.envRoot);
      buildOutput();
    },

    other(item) {
      if (disposed) return;
      if (item.k === 'world') setWorld(item);
      else if (item.k === 'sound') setSound(item);
      else if (item.k === 'voice') setVoice(item);
      else if (item.k === 'drop' && item.what === 'voice') {
        for (const id of item.ids) {
          const voice = voices.get(id);
          if (voice) stop(voice);
          voices.delete(id);
        }
      } else if (item.k === 'drop' && item.what === 'sound') {
        for (const id of item.ids) {
          sounds.delete(id);
          for (const [key, voice] of voices) {
            if (voice.sound !== id) continue;
            stop(voice);
            voices.delete(key);
          }
        }
      }
    },

    get warm() {
      return settled && flushed;
    },

    warmStep,

    started() {
      counting = true;
      spent = 0;
    },

    get restless() {
      return counting && !settled && spent > WORK + WORK_A_LAYOUT * held;
    },

    enter() {
      if (entered || disposed) return;
      entered = true;
      kept = { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type };
      renderer.shadowMap.enabled = world.shadows;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      for (const voice of voices.values()) start(voice);
    },

    leave() {
      if (!entered) return;
      entered = false;
      if (kept) {
        renderer.shadowMap.enabled = kept.enabled;
        renderer.shadowMap.type = kept.type;
        kept = null;
      }
      silence();
      // What came while the visitor was inside is looked at again by the next warm pass.
      settled = false;
    },

    render(camera) {
      if (!mirror || disposed) return;
      intake();
      // Inside, three builds anew at once what lights, fog or the environment changed: hiding the
      // picture's things to spread that work would be worse than the one long frame.
      if (rebuilt) forgetSpares();
      rebuilt = false;
      photograph();
      buildOutput();
      if (pending.length > 0) admit(tree().uses, true);
      clock.value = (performance.now() / 1000) % 1000;
      sight(camera);
      pipeline.render();
    },

    // Every target (the scene's picture, the mirror's, the glow's steps) takes its size from the
    // renderer's drawing buffer when it is next drawn.
    resize() {},

    dispose() {
      if (disposed) return;
      disposed = true;
      if (entered && kept) {
        renderer.shadowMap.enabled = kept.enabled;
        renderer.shadowMap.type = kept.type;
        kept = null;
      }
      entered = false;
      silence();
      master?.disconnect();
      master = null;
      sounds.clear();
      voices.clear();
      for (const one of blooms) one.dispose();
      blooms = [];
      if (reflection !== null) {
        scene.remove(reflection.target);
        reflection.dispose();
      }
      if (mirror) {
        scene.remove(mirror.root);
        envScene.remove(mirror.envRoot);
      }
      scene.environment = null;
      scene.backgroundNode = null;
      envTarget?.dispose();
      envTarget = null;
      pmrem?.dispose();
      pmrem = null;
      small.dispose();
      scenePass.dispose();
      pipeline.dispose();
      pending.length = 0;
      shown.clear();
    },
  };

}
