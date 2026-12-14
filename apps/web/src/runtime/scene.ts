// The scene of one block's interior, and everything the page's renderer does for a visitor inside.
//
// A program behind the wall describes things (./wire); ./mirror makes three objects of them. This file
// holds what is drawn with those objects and is not an object itself: the background and the fog, the
// environment the surfaces reflect, the planar mirror, the picture's last steps (bloom, vignette,
// grain, tone mapping, the screen's colour space), the switch for shadow maps, and sound. It also gets
// an interior ready before anybody steps in, by really drawing it into a tiny target a piece at a time.
//
// THE RENDERER is the page's. It draws the world in a linear colour space with no tone mapping and no
// shadow maps (see ../world), and it must be found exactly so after a visit. So tone mapping and the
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
// cost is bounded by the warm pass: one picture a frame, at most one new material in it.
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
  /** Takes the mirror's groups. Call once, after createMirror. */
  attach(mirror: Mirror): void;
  /** The mirror hands these on: 'world', 'sound', 'voice' and their drops. */
  other(item: Item): void;
  /**
   * True once everything made so far has been through the warm pass. It is as `warmStep` last found
   * it: after new items were applied it is right again only after the next `warmStep`.
   */
  readonly warm: boolean;
  /** Once a frame while the visitor is not inside: draws the next piece into a tiny target so that stepping in does not stall. */
  warmStep(camera: THREE.PerspectiveCamera): void;
  enter(): void;
  leave(): void;
  render(camera: THREE.PerspectiveCamera): void | Promise<void>;
  resize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

/** The most texels of new texture handed to the GPU in one frame. One texture always goes, however large. */
const TEXELS_A_FRAME = 8_000_000;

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

/** What a material reads, found once when it is first seen. */
interface Reads {
  /** The textures to hand to the GPU before it is drawn. */
  textures: THREE.Texture[];
  /** Whether it reads the planar mirror. */
  mirror: boolean;
}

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

const clamp = (value: unknown, low: number, high: number, standard: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : standard;

/**
 * Makes the scene of one interior. `renderer` is the page's, initialised. `report` takes what the scene
 * refused or could not do, for the program's author (it goes down the wire as a `report`).
 */
export function createInteriorScene(
  renderer: THREE.WebGPURenderer,
  report: (kind: ReportKind, about: number, message: string) => void,
): InteriorScene {
  const scene = new THREE.Scene();
  scene.name = 'interior';
  scene.background = new THREE.Color(0, 0, 0);
  // The environment is photographed from a scene of its own, so that nothing of it is in the picture.
  const envScene = new THREE.Scene();
  envScene.name = 'interior environment';
  envScene.background = new THREE.Color(0, 0, 0);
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
  /** Which kind of table is being built right now: `sceneColor` and `bloom` are for 'post' only, `mirror` for surfaces only. */
  let building: 'post' | 'background' | null = null;

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * The picture's last steps: the scene's colour (or the program's own `post`), the glow, vignette and
   * grain by the numbers, then tone mapping and the screen's colour space, which the page's renderer
   * leaves to this node. Built anew only when its shape changes; the numbers are uniforms.
   */
  function buildOutput(): void {
    const glow = postTable === null && world.bloom[0] > 0;
    const key = `${world.tone}|${world.post}|${glow}`;
    if (key === outputKey) {
      if (plainBloom) {
        plainBloom.strength.value = world.bloom[0];
        plainBloom.radius.value = world.bloom[1];
        plainBloom.threshold.value = world.bloom[2];
      }
      return;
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
   * tens of milliseconds.
   */
  function photograph(): void {
    if (world.env === world.photographed || !mirror) return;
    world.photographed = world.env;
    const had = envTarget !== null;
    const old = envTarget;
    envTarget = null;
    if (world.env !== 0) {
      // The environment's materials are drawn nowhere else, so they do not wait for the warm pass.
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

  // ---------- getting ready: the warm pass ----------
  // three builds a material's GPU pipelines in the picture that first draws it, tens of milliseconds
  // each. So a material the mirror made is hidden (Material.visible, which nothing of the wire sets)
  // until it is admitted to a picture, and one is admitted a frame. Its textures go to the GPU before
  // it, a bounded number of texels a frame.
  /** The materials not yet admitted, those that read the mirror first: with the mirror in the picture, everything after it is also built for the mirror's own picture. */
  const pending: THREE.Material[] = [];
  const reads = new WeakMap<THREE.Material, Reads>();
  const uploaded = new WeakSet<THREE.Texture>();
  /** True when something made three build every material anew (lights, fog, the environment): outside, they are admitted one by one again. */
  let rebuilt = false;
  let lightsVersion = -1;
  /** What the tree under the mirror's root held when it was last drawn whole. */
  let drawnTree = '';
  /** False while something is still to be drawn, built or handed to the GPU. */
  let settled = false;
  /** True once the GPU has done all the work of the last warm picture. */
  let flushed = true;
  let flushes = 0;
  let entered = false;
  /** What `enter` took of the renderer, to put back in `leave`. */
  let kept: { enabled: boolean; type: THREE.ShadowMapType } | null = null;

  function materialsOf(object: THREE.Object3D): THREE.Material[] {
    const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return [];
    return Array.isArray(material) ? material : [material];
  }

  /** What a material reads: found by walking its nodes, each once (a table's entries share inputs, and a walk that follows every path would never end). */
  function readsOf(material: THREE.Material): Reads {
    let found = reads.get(material);
    if (found) return found;
    found = { textures: [], mirror: false };
    reads.set(material, found);
    const seen = new Set<object>();
    const textures = new Set<THREE.Texture>();
    const stack: AnyNode[] = [];
    const take = (value: unknown): void => {
      if (value === null || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if ((value as THREE.Texture).isTexture) textures.add(value as THREE.Texture);
      else if ((value as THREE.Node).isNode) stack.push(value);
    };
    for (const name of Object.getOwnPropertyNames(material)) take((material as unknown as Record<string, unknown>)[name]);
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.isTextureNode) {
        if (reflection !== null && node.reflector === reflection.reflector) found.mirror = true;
        else take(node.value);
      }
      for (const child of node.getChildren()) take(child);
    }
    // What the renderer draws into is its own, and a texture with no picture has nothing to hand over.
    found.textures = [...textures].filter((texture) => !(texture as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture && texture.image);
    return found;
  }

  /** Takes the materials the mirror made since the last frame, and hides them until they are admitted. */
  function intake(): void {
    if (!mirror) return;
    let mirrors = false;
    for (const material of mirror.takeNewMaterials()) {
      if (pending.includes(material)) continue;
      material.visible = false;
      const forget = (): void => {
        material.removeEventListener('dispose', forget);
        const at = pending.indexOf(material);
        if (at >= 0) pending.splice(at, 1);
      };
      material.addEventListener('dispose', forget);
      if (readsOf(material).mirror) {
        pending.unshift(material);
        mirrors = true;
      } else {
        pending.push(material);
      }
      settled = false;
    }
    // A mirror that comes after other things were built has them all built again, for its own picture.
    if (mirrors) rebuilt = true;
    if (mirror.lightsVersion !== lightsVersion) {
      if (lightsVersion !== -1) rebuilt = true;
      lightsVersion = mirror.lightsVersion;
      settled = false;
    }
  }

  /** The materials in use under the mirror's root, and a number that changes when the tree does. */
  function tree(): { used: Set<THREE.Material>; shape: string } {
    const used = new Set<THREE.Material>();
    let count = 0;
    let sum = 0;
    mirror!.root.traverse((object: THREE.Object3D) => {
      const materials = materialsOf(object);
      if (materials.length === 0) return;
      count += 1;
      sum = (Math.imul(sum, 31) + object.id * 7 + ((object as THREE.Mesh).geometry?.id ?? 0) * 3) | 0;
      for (const material of materials) {
        used.add(material);
        sum = (sum + material.id) | 0;
      }
    });
    return { used, shape: `${count}:${sum}:${lightsVersion}` };
  }

  /** Hides every admitted material again, to be admitted one a frame. Outside only: inside, the picture would lose its things. */
  function hideAll(used: Set<THREE.Material>): void {
    for (const material of used) {
      if (!material.visible || pending.includes(material) || !reads.has(material)) continue;
      material.visible = false;
      if (readsOf(material).mirror) pending.unshift(material);
      else pending.push(material);
    }
    pending.sort((a, b) => Number(readsOf(b).mirror) - Number(readsOf(a).mirror));
  }

  /**
   * Admits the next material that something under the root uses, once its textures are with the GPU.
   * Says what it did: 'admitted', 'textures' (it handed textures over and the material waits a frame
   * more) or 'none' (nothing in use is waiting).
   */
  function admit(used: Set<THREE.Material>): 'admitted' | 'textures' | 'none' {
    const next = pending.find((material) => used.has(material));
    if (!next) return 'none';
    let texels = 0;
    for (const texture of readsOf(next).textures) {
      if (uploaded.has(texture)) continue;
      const image = texture.image as { width?: number; height?: number };
      const size = (Number(image.width) || 0) * (Number(image.height) || 0) * (texture.generateMipmaps ? 4 / 3 : 1);
      if (texels > 0 && texels + size > TEXELS_A_FRAME) return 'textures';
      try {
        renderer.initTexture(texture);
      } catch (error) {
        // The material is drawn all the same, and three says what is wrong with its texture then.
        console.warn('an interior’s texture could not be handed to the GPU ahead of its material', error);
      }
      uploaded.add(texture);
      texels += size;
    }
    // A material whose own textures are more than one frame's worth is drawn in the frame after them.
    if (texels > TEXELS_A_FRAME) return 'textures';
    pending.splice(pending.indexOf(next), 1);
    next.visible = true;
    return 'admitted';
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
    if (settled) return;
    // The environment is one piece of work, and so is a picture: one of them a frame.
    if (world.env !== world.photographed) {
      photograph();
      return;
    }
    buildOutput();
    const { used, shape } = tree();
    if (rebuilt) {
      rebuilt = false;
      hideAll(used);
    }
    const did = admit(used);
    if (did === 'textures') return;
    if (did === 'none' && shape === drawnTree) {
      settled = true;
      return;
    }

    // The picture, as a visitor inside would get it, but of everything: nothing culled, nothing hidden
    // by the program (it may show it later), and the mirror drawn wherever the camera stands.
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
    try {
      renderer.shadowMap.enabled = world.shadows;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.setRenderTarget(small);
      sight(camera);
      pipeline.render();
    } finally {
      renderer.setRenderTarget(target);
      renderer.shadowMap.enabled = shadows;
      renderer.shadowMap.type = type;
      for (const object of culled) object.frustumCulled = true;
      for (const object of hidden) object.visible = false;
    }
    drawnTree = shape;
    // The GPU builds what it was asked for after the call returns: the interior is ready when that is done.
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
      rebuilt = false;
      photograph();
      buildOutput();
      if (pending.length > 0) admit(tree().used);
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
    },
  };

}
