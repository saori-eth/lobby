// One program behind the wall, looked at by itself: a page with no node, no network and no world but
// a dark ground, one box, and the program of ?program run through the sandbox exactly as the world's
// page runs a block's program (mv-engine/sandbox/program). It is how a program is looked at while it is written,
// and what scripts/look.mjs takes its pictures through. A development page, which the build leaves out: it reads the
// program's files from the repository through the dev server.
//
//   runtime-check.html?program=starter    the folder under dev/blocks: the files its block.json names,
//                                         in the box its block.json says. The starter, if none is named
//   runtime-check.html?test=flood         or a test's program: the folder under tests/runtime/programs,
//                                         main.js and the other .js files beside it
//   &size=19,22,24                        the block's box along x, y, z in metres, if not block.json's
//                                         (a test's program has no block.json: 16,16,16 if not said)
//   &view=hero                            stands at one of the program's views (the table below)
//   &eye=x,y,z,yaw,pitch                  or anywhere: metres in the box's frame, degrees (yaw to the
//                                         left of -Z, pitch up), and a sixth number for the field of view
//   &play                                 follow a program's player and camera, click to capture the mouse
//   &outside                              starts outside the box, in front of its south wall
//   &street                               also draws the block from the street, as scripts/look.mjs asks for it
//   &webgl                                draws with WebGL 2
//
// scripts/look.mjs reads a folder from disk and hands it over as `window.mvProgram` before this page's
// code runs; the page then runs that and reads nothing through the dev server, and ?program names it.
// So a folder anywhere on disk can be looked at, and the page by itself shows the folders under dev/blocks.
//
// This page looks at the INSIDE of a program: `init`, `enter`, `frame` and `leave`. With `&street` the
// sandbox runs the block's `outside` first, as the world has it run, and what passed the rule stands on the
// world's own ground under its sky, drawn by the world's stage. Without it `outside` is not called here.
//
// THE FRAME is the box's: the origin in the middle of its floor, +Y up, the axes the world's. The box
// stands at this page's origin, so the page's frame and the interior's are one, and by default one camera is both
// the page's and the eye handed to the interior.
//
// The page drives the interior as mv-engine/systems/ClientInteriors does, so that what works here works in the world: `create`
// when the page starts (the visit begins), `resize`, `enter` when the eye is 0.3 m inside a wall,
// `update` and `render` for each frame inside, `leave` when it is 0.3 m outside, `dispose` when the
// page goes. Outside, the page draws its own ground and the box's edges. On leaving it checks that the
// renderer came back as it was, as mv-engine/systems/ClientInteriors does, and warns if not.
//
// Drag to look, W A S D or the arrows to walk (Shift is faster), R and F up and down. For a test,
// `window.check` holds the state, every line the interior reported, the views, and calls to place the
// eye, step in and out, give a starting program up, and read how long frames take, how long one
// picture takes until the GPU has done it, and what the gate counts for the program.

import './trusted'; // first: the page's Trusted Types policy
import { Fn, abs, cameraPosition, fract, fwidth, min, oneMinus, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { suit } from 'mv-engine/systems/ClientGraphics';
import type { Interior, InteriorHost, InteriorState } from 'mv-engine/systems/ClientInteriors';
import { ClientLight } from 'mv-engine/systems/ClientLight';
import { ClientOutsides } from 'mv-engine/systems/ClientOutsides';
import { ClientStage } from 'mv-engine/systems/ClientStage';
import { NoInside, heldFor, sandboxedProgram, type Outside } from 'mv-engine/sandbox/program';
import type { World } from 'mv-engine/World';

/** No identity is in play here: the two names only have to be some host's and some owner's. */
const HOST = 'c0'.repeat(32);
const OWNER = 'd0'.repeat(32);

/** A program's files as `sandboxedProgram` takes them (ProgramFiles in mv-engine/sandbox/runtime). */
type Files = Parameters<typeof sandboxedProgram>[0]['files'];
type Vec = [number, number, number];
/** A place to look from: the eye, what it looks at, the vertical field of view in degrees. In the box's frame. */
type View = [eye: Vec, at: Vec, fov: number];

/** The most device pixels to one CSS pixel while an interior is drawn, as in mv-engine/systems/ClientInteriors. */
const INSIDE_PIXEL_RATIO = 1.5;
/** The dark the page clears to, as the screen shows it, as in mv-engine/systems/ClientGraphics. */
const DARK = new THREE.Color().setHex(0x000205, THREE.LinearSRGBColorSpace);
/** Where a standing visitor's eye is above their feet, in metres. */
const HEAD = 1.6;

/**
 * The street's views, in the box's frame.
 *
 * The street is a block of this machine's owner (blocks/street, which git does not hold), handed over as
 * every folder outside dev/blocks is. The numbers are written in the street's own frame, the one its main.js
 * models the street in: its origin is the middle of the main street, which runs along x. `place` takes a place of
 * that frame into the box's exactly as main.js stands the street in the box, turned three quarter
 * turns to the left as seen from above and moved so that the mouth of the alley is in the middle of
 * the box's floor: (x, y, z) becomes (-(z + 4.5), y, x + 1). In the box the street runs along z, and
 * the end a visitor comes in at is in the south wall (+Z).
 *
 * So `hero` is at (-6.8, 1.62, 9.6) in the box's frame. `entry` is at (-7.1, 1.62, 11.5): half a metre
 * inside the south wall, which is 12 m from the middle, looking up the street.
 */
function streetViews(): Record<string, View> {
  const place = ([x, y, z]: Vec): Vec => [-(z + 4.5), y, x + 1];
  const own: Record<string, View> = {
    hero: [[8.6, 1.62, 2.3], [-3.5, 3.0, -6.5], 58], alley: [[0.4, 1.6, -1.2], [-0.6, 2.6, -12], 60], konbini: [[-5.5, 1.55, -1.4], [-8.5, 1.5, -6], 55],
    izakaya: [[5.2, 1.5, -1.7], [6.8, 1.7, -5], 55], vending: [[-3.0, 1.5, 1.2], [-4.9, 1.05, 4.2], 50], bicycle: [[-2.2, 1.0, 2.6], [-3.3, 0.6, 4.0], 45],
    silhouette: [[10.5, 1.6, 3.2], [-2, 11, -6], 70], wide: [[13.5, 5.5, 2.5], [-2, 1.5, -5], 62],
    entry: [[10.5, 1.62, 2.6], [10.5 - Math.sin(0.98), 1.62, 2.6 - Math.cos(0.98)], 70],
  };
  return Object.fromEntries(Object.entries(own).map(([name, [eye, at, fov]]) => [name, [place(eye), place(at), fov]]));
}

/** The views of the programs this page knows. A program without any is looked at from the middle of its floor, or from ?eye. */
const VIEWS: Record<string, Record<string, View>> = { street: streetViews() };

/**
 * The text of every file of the folders under dev/blocks, and of every JavaScript file of a test's
 * program, each read from the dev server when it is asked for. They are read as text, which is what
 * these folders hold. Nothing in a production build.
 */
const SOURCES: Record<string, () => Promise<string>> = import.meta.env.DEV
  ? {
      ...import.meta.glob<string>('../../../dev/blocks/*/**/*', { query: '?raw', import: 'default' }),
      ...import.meta.glob<string>('../tests/runtime/programs/*/*.js', { query: '?raw', import: 'default' }),
    }
  : {};

/** A program to run, and the box its folder says it is written for, if its folder says one. */
interface Read {
  files: Files;
  size?: Vec;
}

/** A folder that scripts/look.mjs read from disk and handed over: what its block.json says, and each file's bytes in base64. */
interface Given {
  size: Vec;
  main: string;
  files: [path: string, base64: string][];
}

/**
 * What a block.json says, by the rules of the contract (mv-engine/program.d.ts): `size` is needed,
 * `main` is "main.js" if left out, `files` is the main file alone if left out and must hold it, and no
 * other member is known but `api` and `sleeps`, which are the host's. Whether the paths are ones a folder may name is the host's check to make; a
 * path this page cannot read fails by its name.
 */
function readBlockJson(text: string, where: string): { size: Vec; main: string; files: string[] } {
  const json: unknown = JSON.parse(text);
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error(`${where} must hold one object`);
  const { size, main = 'main.js', files = [main], api: _api, sleeps: _sleeps, ...unknown } = json as Record<string, unknown>;
  if (Object.keys(unknown).length) throw new Error(`${where}: "${Object.keys(unknown)[0]}" is not a member a block.json has, which are size, main, files, api and sleeps`);
  if (!(Array.isArray(size) && size.length === 3 && size.every((side) => Number.isInteger(side) && side >= 1))) throw new Error(`${where}: "size" must be [x, y, z] in whole metres`);
  if (typeof main !== 'string' || !Array.isArray(files) || !files.every((path) => typeof path === 'string') || !files.includes(main)) {
    throw new Error(`${where}: "files" must be a list of paths that holds the main file`);
  }
  return { size: size as Vec, main, files: files as string[] };
}

/**
 * Reads a program's files as bytes. A folder under dev/blocks: the files its block.json names, and its
 * box. A test's program: main.js and every other .js file of its folder, and no box.
 */
async function readProgram(name: string, test: boolean): Promise<Read> {
  const text = (path: string) => SOURCES[path]().then((source): Uint8Array => new TextEncoder().encode(source));
  if (test) {
    const folder = `../tests/runtime/programs/${name}/`;
    const paths = Object.keys(SOURCES).filter((path) => path.startsWith(folder));
    if (!paths.includes(`${folder}main.js`)) throw new Error(`tests/runtime/programs/${name}/main.js is not there`);
    return { files: { main: 'main.js', files: await Promise.all(paths.map(async (path): Promise<[string, Uint8Array]> => [path.slice(folder.length), await text(path)])) } };
  }
  const folder = `../../../dev/blocks/${name}/`;
  if (!SOURCES[`${folder}block.json`]) throw new Error(`dev/blocks/${name}/block.json is not there`);
  const block = readBlockJson(await SOURCES[`${folder}block.json`](), `dev/blocks/${name}/block.json`);
  const missing = block.files.find((path) => !SOURCES[folder + path]);
  if (missing !== undefined) throw new Error(`dev/blocks/${name}/${missing}, which block.json names, is not there`);
  const files = await Promise.all(block.files.map(async (path): Promise<[string, Uint8Array]> => [path, await text(folder + path)]));
  return { files: { main: block.main, files }, size: block.size };
}

/** The program scripts/look.mjs handed over, as `readProgram` gives one. */
function givenProgram(given: Given): Read {
  const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return { files: { main: given.main, files: given.files.map(([path, base64]): [string, Uint8Array] => [path, bytes(base64)]) }, size: given.size };
}

/** `count` numbers from a parameter like "19,22,24", or undefined if it is not that. */
function numbers(text: string | null, least: number, most = least): number[] | undefined {
  const parts = (text ?? '').split(',').map(Number);
  return text !== null && parts.length >= least && parts.length <= most && parts.every(Number.isFinite) ? parts : undefined;
}

/** A flat dark plane with a faint line every metre and a stronger one every eight, as the world's ground has them. */
function createGround(): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  const line = (spacing: number, width: number) => {
    const q = positionWorld.xz.div(spacing);
    const d = abs(fract(q.sub(0.5)).sub(0.5)).div(fwidth(q));
    return oneMinus(min(min(d.x, d.y).div(width), 1));
  };
  material.fragmentNode = Fn(() => {
    const far = oneMinus(smoothstep(40, 160, positionWorld.sub(cameraPosition).length()));
    return vec4(vec3(0, 0.85, 1).mul(line(1, 1).mul(0.22).max(line(8, 1.2).mul(0.55))).mul(far).add(vec3(0, 0.012, 0.02)), 1);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.frustumCulled = false;
  return mesh;
}

/** Where the middle of the block stands in the street, along x and z: the middle of a cell, since the ground's roads run along the edges. */
const PLOT = 32;

/** The street, with one block in it: the world's own stage, its light and its keeper of outsides, in a world that holds nothing else. `view` is what it is looked at with. */
function makeStreet([x, y, z]: Vec, host: string, renderer: THREE.WebGPURenderer, view: THREE.PerspectiveCamera): { stage: ClientStage; rig: THREE.Group; outsides: ClientOutsides; light: ClientLight } {
  const rig = new THREE.Group();
  const blocks = new Map([[host, { min: { x: PLOT - x / 2, z: PLOT - z / 2 }, size: { x, y, z } }]]);
  const world = { graphics: { rig, renderer, view }, entities: { blocks }, interiors: {} } as unknown as World;
  const stage = (world.stage = new ClientStage(world));
  const outsides = (world.outsides = new ClientOutsides(world));
  const light = (world.light = new ClientLight(world));
  stage.init();
  light.start();
  return { stage, rig, outsides, light };
}

/** What an interior may change on the renderer between `enter` and `leave`, read so that it can be compared after. */
function rendererState(renderer: THREE.WebGPURenderer): Record<string, unknown> {
  const clear = renderer.getClearColor(new THREE.Color());
  return {
    toneMapping: renderer.toneMapping, toneMappingExposure: renderer.toneMappingExposure, outputColorSpace: renderer.outputColorSpace,
    'shadowMap.enabled': renderer.shadowMap.enabled, 'shadowMap.type': renderer.shadowMap.type, 'the render target': renderer.getRenderTarget(),
    'the clear colour': `${clear.getHexString()} ${renderer.getClearAlpha()}`,
  };
}

async function main(): Promise<void> {
  const query = new URLSearchParams(location.search);
  const play = query.has('play');
  const test = query.get('test');
  const name = test ?? query.get('program') ?? 'starter';
  // The program is read first, since its folder says how large the box is. A folder that cannot be
  // read fails below, where the interior is made, and stands in the box of a program that says none.
  const given = (window as { mvProgram?: Given }).mvProgram;
  const reading: Promise<Read> = given ? Promise.resolve(givenProgram(given)) : readProgram(name, test !== null);
  const saidSize = await reading.then(
    (read) => read.size,
    () => undefined,
  );
  const size = (numbers(query.get('size'), 3) ?? saidSize ?? [16, 16, 16]) as Vec;
  const views = (test === null ? VIEWS[name] : undefined) ?? {};
  const said = document.getElementById('say')!;

  // The renderer as the world makes it (mv-engine/systems/ClientGraphics): it converts no colours, maps no tones, has no shadow maps.
  const { gpu } = navigator as { gpu?: { requestAdapter(): Promise<object | null> } };
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    forceWebGL: query.has('webgl') || gpu === undefined || (await gpu.requestAdapter()) === null,
    reversedDepthBuffer: true,
  });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(DARK);
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  const backend = 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2';

  // Outside: the ground, and the box's edges so that it is seen where the block is.
  const outside = new THREE.Scene();
  outside.add(createGround());
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)), new THREE.LineBasicNodeMaterial({ color: 0x3fb8e0 }));
  edges.position.y = size[1] / 2;
  outside.add(edges);

  // The eye. It has no parent: its place is its place in the box's frame.
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 2000);
  suit(camera, renderer);

  const street = query.has('street') ? makeStreet(size, HOST, renderer, camera) : undefined;
  /** What came of the block's `outside`, once it is known and if it was asked for. */
  let seen: Outside | undefined;

  const eye = { x: 0, y: HEAD, z: 0, yaw: 0, pitch: 0 };
  /** Where `walkTo` sends the eye, level and at a visitor's pace, and how fast; null while it stands. */
  let heading: { x: number; z: number; speed: number } | null = null;
  const setEye = (x: number, y: number, z: number, yawDegrees = 0, pitchDegrees = 0, fov = 70): void => {
    heading = null;
    Object.assign(eye, { x, y, z, yaw: (yawDegrees * Math.PI) / 180, pitch: (pitchDegrees * Math.PI) / 180 });
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  };
  const setView = (view: string): boolean => {
    if (!views[view]) return false;
    const [from, at, fov] = views[view];
    const d = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
    setEye(...from, (Math.atan2(-d[0], -d[2]) * 180) / Math.PI, (Math.asin(d[1] / Math.hypot(...d)) * 180) / Math.PI, fov);
    return true;
  };
  /** In front of the south wall, looking at it. */
  const standOutside = (): void => setEye(0, HEAD, size[2] / 2 + 6, 0, 8);
  /** Somewhere inside: the view asked for, else the program's first, else the middle of the floor. */
  const standInside = (): void => {
    const at = numbers(query.get('eye'), 3, 6);
    if (at) setEye(at[0], at[1], at[2], at[3], at[4], at[5]);
    else if (!setView(query.get('view') ?? '') && !setView(Object.keys(views)[0] ?? '')) setEye(0, HEAD, 0);
  };
  if (query.has('outside')) standOutside();
  else standInside();
  const feet = new THREE.Vector3();
  const head = play ? new THREE.Object3D() : camera;
  const placeCamera = (): void => {
    feet.set(eye.x, play ? Math.max(0, eye.y - HEAD) : 0, eye.z);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.rotation.set(eye.pitch, eye.yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    if (play) {
      head.position.copy(camera.position);
      head.quaternion.copy(camera.quaternion);
      head.updateMatrixWorld();
    }
  };
  placeCamera();

  // Looking and walking.
  const keys = new Set<string>();
  const taps = new Set<string>();
  const press = (key: string) => { keys.add(key); taps.add(key); };
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Escape' || event.key === 'Escape') return;
    // The page reserves Tab for the tablet even in blocks that control movement.
    if (play && event.key === 'Tab' && !event.shiftKey) return;
    if (!play) keys.add(event.code);
    else if (!event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) press(event.code);
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  const clear = () => { keys.clear(); taps.clear(); };
  window.addEventListener('blur', clear);
  if (play) {
    renderer.domElement.addEventListener('mousedown', (event) => {
      if (document.pointerLockElement === renderer.domElement) press('Mouse' + event.button);
      else if (event.button === 0) void renderer.domElement.requestPointerLock()?.catch(() => {});
    });
    renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
    document.addEventListener('pointerlockchange', clear);
    window.addEventListener('mouseup', (event) => keys.delete('Mouse' + event.button));
  }
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (event.buttons === 0 && document.pointerLockElement !== renderer.domElement) return;
    eye.yaw -= event.movementX * 0.004;
    eye.pitch = Math.max(-1.5, Math.min(1.5, eye.pitch - event.movementY * 0.004));
  });
  const move: [number, number] = [0, 0];
  const walk = (delta: number, controlled: boolean): void => {
    const held = (...codes: string[]) => (codes.some((code) => keys.has(code)) ? 1 : 0);
    const forward = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown');
    const right = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    move[0] = right;
    move[1] = forward;
    if (controlled) return;
    const speed = (held('ShiftLeft', 'ShiftRight') ? 8 : 2.5) * delta;
    eye.x += (-Math.sin(eye.yaw) * forward + Math.cos(eye.yaw) * right) * speed;
    eye.z += (-Math.cos(eye.yaw) * forward - Math.sin(eye.yaw) * right) * speed;
    eye.y = Math.max(0.1, eye.y + (held('KeyR') - held('KeyF')) * speed);
  };

  // The interior, and how the page stands with it.
  let state: InteriorState = 'starting';
  let interior: Interior | undefined;
  let inside = false;
  let drawing = false;
  let before: Record<string, unknown> | undefined;
  let ratio: number | undefined;
  let readyMs: number | undefined;
  const started = performance.now();
  const reports: [ms: number, text: string][] = [];
  const report = (text: string): void => {
    reports.push([Math.round(performance.now() - started), text]);
  };
  const fail = (error: unknown): void => {
    console.error('the interior failed', error);
    if (state === 'entered') stepOut();
    state = 'failed';
    report(`failed: ${String(error).split('\n')[0].slice(0, 300)}`);
  };
  const stepIn = (): void => {
    before = rendererState(renderer);
    state = 'entered';
    try {
      const now = renderer.getPixelRatio();
      if (now > INSIDE_PIXEL_RATIO) {
        ratio = now;
        renderer.setPixelRatio(INSIDE_PIXEL_RATIO);
        interior!.resize(window.innerWidth, window.innerHeight, INSIDE_PIXEL_RATIO);
      }
      interior!.enter();
    } catch (error) {
      fail(error);
    }
  };
  function stepOut(): void {
    state = 'ready';
    try {
      interior?.leave();
    } catch (error) {
      console.error('the interior failed as the visitor left', error);
    }
    // The world must come back exactly as it was: what the interior left changed is said, and put back by the page's next clear.
    const after = rendererState(renderer);
    const left = before ? Object.keys(before).filter((key) => before![key] !== after[key]) : [];
    before = undefined;
    if (left.length) {
      report(`leave() did not put back ${left.join(', ')}`);
      console.warn(`the interior did not put back ${left.join(', ')} when the visitor left`);
    }
    if (ratio !== undefined) {
      renderer.setPixelRatio(ratio);
      ratio = undefined;
      try {
        interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      } catch (error) {
        console.error('the interior failed as the canvas changed', error);
      }
    }
  }
  /** Whether the eye is in the box. */
  const isInside = (): boolean => Math.abs(eye.x) < size[0] / 2 && Math.abs(eye.z) < size[2] / 2 && eye.y >= 0 && eye.y < size[1];

  const host: InteriorHost = {
    renderer,
    camera,
    eye: head,
    feet,
    report(text) {
      if (state === 'starting') report(text);
    },
  };
  // The visit begins with the page.
  /** Whether the program failed only for having no inside, which is no mistake. */
  let empty = false;
  let program: ReturnType<typeof sandboxedProgram> | undefined;
  const hear = (answer: Outside): void => {
    seen = answer;
    if (answer.state === 'drawn') street?.outsides.set(HOST, answer.placed);
  };
  reading
    .then(({ files }) => (program = sandboxedProgram({ files, name: new Uint8Array(32), host: HOST, owner: OWNER, size }, { outside: street !== undefined, onOutside: hear, hooks: { sends() {}, share() {}, acts() {} } })).create(host))
    .then((made) => {
      made.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      interior = made;
      readyMs = performance.now() - started;
      state = 'ready';
    })
    .catch((error: unknown) => {
      if (!(error instanceof NoInside)) return fail(error);
      empty = true;
      state = 'failed';
      report('the program has no inside: its main file exports no function init');
    });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    try {
      interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
    } catch (error) {
      fail(error);
    }
  });
  window.addEventListener('pagehide', () => {
    if (state === 'entered') stepOut();
    interior?.dispose();
    interior = undefined;
  });

  // Frames: how long from one to the next, and how long the page's own part of drawing one took.
  const between: number[] = [];
  const drawn: number[] = [];
  /** Every frame of the page since it started: when it began (ms since the page started) and how long after the one before. */
  const gaps: [at: number, ms: number][] = [];
  /** While `alone` measures: how many pictures are still to be timed, and the times so far. */
  let sampling: { left: number; took: number[] } | null = null;
  /** Resolves when the GPU has done everything handed to it so far. */
  const gpuDone = async (): Promise<void> => {
    const backend = renderer.backend as unknown as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } }; gl?: { finish(): void } };
    if (backend.device) await backend.device.queue.onSubmittedWorkDone();
    else backend.gl?.finish();
  };
  let frames = 0;
  let last = performance.now();
  let lastSaid = 0;
  const median = (list: number[]): number => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : 0);
  const say = (): void => {
    const fps = between.length ? 1000 / (between.reduce((a, b) => a + b, 0) / between.length) : 0;
    const where = `${eye.x.toFixed(1)}, ${eye.y.toFixed(1)}, ${eye.z.toFixed(1)}`;
    said.textContent = `${name} in ${size.join(' x ')} m, ${backend}: ${state}${state === 'entered' ? '' : inside ? ' (inside the box)' : ' (outside the box)'}\n${reports.at(-1)?.[1] ?? ''}\n${fps.toFixed(0)} frames a second, eye at ${where}`;
  };

  /** Who waits for a picture of the next frame drawn, and whether this frame drew one. */
  const waiting: ((picture: Blob | null) => void)[] = [];
  let rendered = false;
  /**
   * The picture this frame drew, as PNG, to those waiting for it. It is read now, in the task that drew it: after it the
   * canvas may already be blank.
   */
  const capture = (): void => {
    if (!rendered || !waiting.length) return;
    const given = waiting.splice(0);
    renderer.domElement.toBlob((picture) => given.forEach((resolve) => resolve(picture)), 'image/png');
  };

  renderer.setAnimationLoop((ms: number) => {
    rendered = false;
    frame(ms);
    capture();
  });
  function frame(ms: number): void {
    const now = performance.now();
    const delta = Math.min(0.1, (now - last) / 1000);
    between.push(now - last);
    if (between.length > 120) between.shift();
    if (gaps.length < 200_000) gaps.push([Math.round(now - started), +(now - last).toFixed(1)]);
    last = now;
    frames += 1;
    const asked = play && state === 'entered' ? interior?.asked() : null;
    walk(delta, !!asked);
    // Walked by `walkTo`: the feet move with the eye, so the program sees a visitor walk.
    if (heading && !asked) {
      const dx = heading.x - eye.x;
      const dz = heading.z - eye.z;
      const left = Math.hypot(dx, dz);
      const step = heading.speed * delta;
      if (left <= step) {
        eye.x = heading.x;
        eye.z = heading.z;
        heading = null;
      } else {
        eye.x += (dx / left) * step;
        eye.z += (dz / left) * step;
      }
    }
    if (asked) {
      const [x, y, z] = asked.player.position;
      eye.x = x; eye.y = y + HEAD; eye.z = z;
    }
    placeCamera();
    inside = isInside();
    if (state === 'ready' && inside) stepIn();
    else if (state === 'entered' && !inside) stepOut();
    if (now - lastSaid > 250) {
      lastSaid = now;
      say();
    }
    if (play) said.hidden = !!asked;
    if (state !== 'entered' || !interior) {
      // Until something is drawn, and if nothing ever is, the box's edges stand for the block.
      rendered = true;
      if (!street || seen?.state !== 'drawn') return void renderer.render(outside, camera);
      // The eye in the street's frame, for this picture: `placeCamera` sets it anew in every frame.
      camera.position.x += PLOT;
      camera.position.z += PLOT;
      street.rig.position.copy(camera.position);
      street.stage.postUpdate();
      street.light.update(delta);
      street.stage.prepare(camera, window.innerHeight, delta);
      return void renderer.render(street.stage.scene, camera);
    }
    // The picture before is still being drawn: it stays on the canvas.
    if (drawing) return;
    try {
      if (play) {
        if (asked) {
          camera.position.fromArray(asked.view.position);
          camera.quaternion.fromArray(asked.view.rotation);
          camera.fov = asked.view.fov;
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld();
        }
        interior.give({ held: asked ? 1 : 0, keys: new Set([...keys, ...taps]), move, grounded: true });
      }
      taps.clear();
      interior.update(ms / 1000, delta);
      const picture = interior.render();
      // A picture still being drawn is taken when the next one is done.
      rendered = !picture;
      if (picture) {
        drawing = true;
        picture.then(
          () => (drawing = false),
          (error: unknown) => {
            drawing = false;
            fail(error);
          },
        );
      }
    } catch (error) {
      fail(error);
    }
    drawn.push(performance.now() - now);
    if (drawn.length > 120) drawn.shift();
    if (sampling && sampling.left > 0) {
      const { took } = sampling;
      sampling.left -= 1;
      void gpuDone().then(() => took.push(+(performance.now() - now).toFixed(2)));
    }
  }

  Object.assign(window, {
    check: {
      get state() {
        return state;
      },
      reports,
      views,
      /** What came of the block's `outside`, in plain words for an author: null until it is known, and without `&street`. */
      get outside() {
        if (!seen) return null;
        if (seen.state === 'drawn') return { state: seen.state, shape: `${seen.placed.vertices} vertices, ${seen.placed.triangles} triangles` };
        if (seen.state === 'refused') return { state: seen.state, why: `${seen.code}: ${seen.message}` };
        return seen.state === 'failed' ? { state: seen.state, why: `${seen.kind}: ${seen.message}` } : { state: seen.state };
      },
      /** True once the program is known to have no inside. */
      get empty() {
        return empty;
      },
      /** Whether the street's light is worked out for where the eye is. */
      get lit() {
        return !street || street.light.settled;
      },
      setEye,
      setView,
      /** A PNG of the next picture the page draws, from where the eye is then. */
      capture: (): Promise<Blob> =>
        new Promise((resolve, reject) => waiting.push((picture) => (picture ? resolve(picture) : reject(new Error('the canvas gave no picture'))))),
      /**
       * Walks the eye level to (x, z) in the box's frame at `speed` metres a second, looking as it looks,
       * and stops there: the program sees the visitor's feet move and `f.me.velocity` as when a person
       * walks. Setting the eye or a view stops it. Not while the program moves the player itself.
       */
      walkTo: (x: number, z: number, speed: number): void => {
        heading = [x, z, speed].every(Number.isFinite) && speed > 0 ? { x, z, speed } : null;
      },
      /** Whether the eye is still on its way to where `walkTo` sent it. */
      get walking() {
        return heading !== null;
      },
      /** Puts the eye inside the box: the page steps in with its next frame, if the interior is ready. */
      enter: standInside,
      /** Puts the eye outside the box: the page steps out with its next frame. */
      leave: standOutside,
      /** Gives up a program that is still starting: its sandbox is closed and the state becomes `failed`. */
      stop: () => program?.stop(),
      /** Ends the visit: steps out and disposes of the interior, as the page does when it goes. */
      dispose: () => {
        if (state === 'entered') stepOut();
        interior?.dispose();
        interior = undefined;
        state = 'failed';
      },
      /** What the gate counts for the program now (mv-engine/sandbox/wire Held). */
      held: () => heldFor(HOST),
      /** How many frames the page holds: one for each sandbox that lives. */
      sandboxes: () => document.querySelectorAll('iframe').length,
      /** Every frame since the page started: [when it began in ms, ms since the one before]. */
      gaps: () => gaps,
      /**
       * How long each of the next `count` pictures takes, in ms from the page's call until the GPU
       * has done it. One picture for each frame of the page, as always: three draws a scene's passes
       * once a frame, so pictures asked for faster than that would not be whole ones. Only while inside.
       */
      alone: async (count: number): Promise<number[]> => {
        if (state !== 'entered' || !interior) return [];
        const took: number[] = [];
        sampling = { left: count, took };
        while (took.length < count && state === 'entered') await new Promise((next) => setTimeout(next, 20));
        sampling = null;
        return took;
      },
      stats: () => ({
        program: name,
        size,
        backend,
        state,
        readyMs: readyMs === undefined ? null : Math.round(readyMs),
        frames,
        pixelRatio: renderer.getPixelRatio(),
        /** Milliseconds from one frame to the next, and of the page's own work in a frame inside (the GPU's is not in it), over the last 120 frames. */
        frameMs: { median: +median(between).toFixed(2), worst: +Math.max(0, ...between).toFixed(2) },
        drawMs: { median: +median(drawn).toFixed(2), worst: +Math.max(0, ...drawn).toFixed(2) },
        drawCalls: renderer.info.render.drawCalls,
        triangles: renderer.info.render.triangles,
        eye: { ...eye, fov: camera.fov },
      }),
    },
  });
}

main().catch((error: unknown) => {
  console.error(error);
  document.getElementById('say')!.textContent = `failed: ${String(error)}`;
});
