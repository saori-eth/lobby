// The page side of tests/runtime/scene.mjs. One small night scene built by hand with three's real TSL:
// a wet road that reads the planar mirror, standard and physical things, glowing things, a spot light
// with a shadow, point lights, an environment made of bright cards, fog, glow, vignette, ACES.
//
// ?mode=runtime (the default) draws it through packages/engine/sandbox/scene.ts under a stand-in mirror, with the
// renderer set up as the page's own (linear output, no tone mapping, no shadow maps).
// ?mode=plain draws the same things with a plain three setup that leaves tone mapping and sRGB to the
// renderer. The two pictures are to be the same.
//
// What the test drives is on `window.t`.
import * as THREE from 'three/webgpu';
import { cameraPosition, clamp, cos, dot, float, hash, floor, ivec2, length, mix, normalView, pass, positionLocal, positionViewDirection, positionWorld, pow, reflector, screenUV, sin, smoothstep, texture, textureLoad, vec2, vec3 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

const query = new URLSearchParams(location.search);
const mode = query.get('mode') ?? 'runtime';
const WIDTH = 640, HEIGHT = 360;
const MIRROR_Y = 0.004;
/** [eye, looks at, vertical field of view]. */
const VIEWS = { front: [[4.5, 1.62, 7], [0, 1.2, -1], 58], left: [[-6, 2.4, 3], [1, 0.8, -2], 60], low: [[1.5, 0.5, 5], [0.5, 1.5, -3], 50], high: [[0, 6, 6], [0, 0, -1], 55], screen: [[0, 1.5, 8], [0, 1.5, 0], 50] };
const BACKGROUND = new THREE.Color(0x04060b), FOG = new THREE.Color(0x070a11), ENV_BACKGROUND = new THREE.Color(0x05070c);
/** The red lamp box and the blue ball: bright, plain, and looked for in the mirror. */
const RED = [2, 2.5, -3], BLUE = [-3, 1.5, -2];

/**
 * Builds the things. `mirrorColor(y, resolution, distort)` gives the mirror's colour node. Returns the
 * drawn things and lights (to go under one root), the environment's cards, and the materials in the
 * order they were made.
 */
function build(mirrorColor, count, lit) {
  const things = [], materials = [], cards = [];
  const keep = (material) => { materials.push(material); return material; };
  const put = (geometry, material, [x, y, z], shadow = true) => { const mesh = new THREE.Mesh(geometry, material); mesh.position.set(x, y, z); mesh.castShadow = shadow; mesh.receiveShadow = shadow; things.push(mesh); return mesh; };

  // The road: asphalt, with what the mirror shows laid on it by the angle it is seen at, as the street does.
  const wp = positionWorld.xz;
  const distort = vec2(sin(wp.x.mul(9)).mul(0.003), cos(wp.y.mul(7)).mul(0.004));
  const shown = mirrorColor(MIRROR_Y, 0.5, distort);
  const ground = keep(new THREE.MeshStandardNodeMaterial());
  ground.colorNode = mix(vec3(0.028, 0.03, 0.034), vec3(0.07, 0.07, 0.072), hash(floor(wp.x.mul(3)).add(floor(wp.y.mul(3)).mul(57))));
  ground.roughnessNode = float(0.3);
  ground.metalnessNode = float(0);
  const ndv = clamp(dot(normalView, positionViewDirection), 0, 1), fresnel = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 4.0)));
  ground.emissiveNode = shown.rgb.mul(0.8).mul(fresnel.mul(0.95).add(0.05));
  const road = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), ground); road.rotation.x = -Math.PI / 2; road.receiveShadow = true; things.push(road);

  // Standard things, each with a material of its own, so the warm pass has something to count.
  const box = new THREE.BoxGeometry(1, 1, 1), ball = new THREE.SphereGeometry(0.6, 32, 16);
  for (let i = 0; i < count; i++) {
    const material = keep(new THREE.MeshStandardNodeMaterial({ roughness: 0.25 + 0.6 * ((i * 37) % 10) / 10, metalness: i % 3 === 0 ? 0.8 : 0.05 }));
    // Each has a shader of its own: the stripes are part of the material's code.
    const stripes = sin(positionWorld.y.mul(6 + i)).mul(0.5).add(0.5);
    material.colorNode = mix(vec3(0.6, 0.35 + 0.05 * (i % 5), 0.2), vec3(0.15, 0.3, 0.55 + 0.04 * (i % 7)), stripes);
    const angle = (i / count) * Math.PI * 2, r = 3 + (i % 3) * 1.3;
    put(i % 2 ? box : ball, material, [Math.cos(angle) * r, 0.5 + (i % 4) * 0.35, Math.sin(angle) * r - 2]);
  }
  if (count > 0) {
  const coat = keep(new THREE.MeshPhysicalNodeMaterial({ color: 0x802010, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 }));
  put(new THREE.TorusKnotGeometry(0.6, 0.2, 120, 16), coat, [0, 1.4, -2]);
  }
  const far = cameraPosition.sub(positionWorld);
  const red = keep(new THREE.MeshBasicNodeMaterial()); red.colorNode = vec3(5, 0.15, 0.1).mul(smoothstep(0, 1, length(far)));
  put(new THREE.BoxGeometry(0.8, 0.8, 0.8), red, RED, false);
  const blue = keep(new THREE.MeshBasicNodeMaterial()); blue.colorNode = vec3(0.1, 0.4, 5);
  put(new THREE.SphereGeometry(0.4, 24, 12), blue, BLUE, false);
  // A tall post with a bright top: which way up the mirror shows the scene is read off it.
  const post = keep(new THREE.MeshBasicNodeMaterial()); post.colorNode = mix(vec3(0.02, 0.5, 0.02), vec3(4, 4, 0.2), smoothstep(3.2, 3.4, positionWorld.y));
  put(new THREE.BoxGeometry(0.25, 4, 0.25), post, [-0.5, 2, -5], false);

  if (lit) {
  const hemi = new THREE.HemisphereLight(0x1c2a44, 0x0a0808, 0.3); things.push(hemi);
  const spot = new THREE.SpotLight(0xcfe0ff, 170, 22, 1.05, 0.7, 1.7); spot.position.set(1, 7, 2); spot.target.position.set(0, 0, -1); spot.castShadow = true; spot.shadow.mapSize.set(1024, 1024); spot.shadow.bias = -0.0015; spot.shadow.camera.near = 0.3; spot.shadow.camera.far = 24; things.push(spot, spot.target);
  for (const [color, x, y, z] of [[0xff2bd6, -4, 2, 1], [0x35f0ff, 4, 1.5, -4], [0xffc030, 0, 3, -6]]) { const light = new THREE.PointLight(color, 30, 14, 1.8); light.position.set(x, y, z); things.push(light); }
  }

  const card = (color, k, x, y, z, w, h, ry) => { const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide })); mesh.position.set(x, y, z); mesh.rotation.y = ry; mesh.updateMatrixWorld(); cards.push(mesh); };
  card(0xe6fff0, 6, -8, 1, -9, 10, 2.4, 0); card(0xff5a22, 5, 8, 1, -9, 5, 2, 0); card(0xff2bd6, 6, -10, 2, 2, 3, 1, Math.PI / 2); card(0x35f0ff, 5, 10, 3, 3, 2, 3, -Math.PI / 2); card(0xcfe0ff, 8, 0, 9, 0, 2, 2, 0);
  return { things, materials, cards };
}

function place(camera, name) {
  const [eye, at, fov] = VIEWS[name];
  camera.fov = fov; camera.aspect = WIDTH / HEIGHT; camera.near = 0.05; camera.far = 200; camera.updateProjectionMatrix();
  camera.position.set(...eye); camera.lookAt(...at); camera.updateMatrixWorld(true);
}

/** The canvas as it stands, as RGBA bytes. Read in the task that drew it. */
function pixels(canvas) {
  const copy = new OffscreenCanvas(WIDTH, HEIGHT), g = copy.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, WIDTH, HEIGHT);
  return g.getImageData(0, 0, WIDTH, HEIGHT).data;
}
const base64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** Where a point of the scene, and its image in the mirror, fall on the canvas: [x, y] in pixels, or null behind the camera. */
function onCanvas(camera, [x, y, z]) {
  const at = (px, py, pz) => { const v = new THREE.Vector3(px, py, pz).project(camera); return v.z > 1 || v.z < -1 ? null : [Math.round((v.x * 0.5 + 0.5) * WIDTH), Math.round((0.5 - v.y * 0.5) * HEIGHT)]; };
  return { itself: at(x, y, z), mirrored: at(x, 2 * MIRROR_Y - y, z) };
}

function readState(renderer) {
  const c = renderer.getClearColor(new THREE.Color());
  return { toneMapping: renderer.toneMapping, toneMappingExposure: renderer.toneMappingExposure, outputColorSpace: renderer.outputColorSpace, shadows: renderer.shadowMap.enabled, shadowType: renderer.shadowMap.type, target: renderer.getRenderTarget() === null ? 'canvas' : 'a target', clearColor: c.getHex(), clearAlpha: renderer.getClearAlpha(), pixelRatio: renderer.getPixelRatio(), autoClear: renderer.autoClear, xr: renderer.xr.enabled };
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const count = Number(query.get('count') ?? 12), lit = query.get('lights') !== '0';
// As the page has it (packages/engine/systems/ClientGraphics.ts): a depth that runs from far to near.
const renderer = new THREE.WebGPURenderer({ antialias: true, reversedDepthBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(WIDTH, HEIGHT);
document.body.appendChild(renderer.domElement);
const camera = new THREE.PerspectiveCamera();
const gpuDone = () => renderer.backend.device.queue.onSubmittedWorkDone();

if (mode === 'plain') {
  // three's reflector as the page corrects it for a depth that runs from far to near: three's own shows nothing then.
  const { deepen } = await import('mv-engine/sandbox/scene.ts');
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1; renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();
  const scene = new THREE.Scene(); scene.background = BACKGROUND.clone(); scene.fog = new THREE.FogExp2(FOG, 0.02);
  let refl;
  const made = build((y, resolution, distort) => { refl = reflector({ resolutionScale: resolution }); deepen(renderer, refl.reflector); refl.target.rotateX(-Math.PI / 2); refl.target.position.y = y; scene.add(refl.target); refl.uvNode = refl.uvNode.add(distort); return refl; }, count, lit);
  scene.add(...made.things);
  const es = new THREE.Scene(); es.background = ENV_BACKGROUND.clone(); es.add(...made.cards);
  const pmrem = new THREE.PMREMGenerator(renderer); scene.environment = pmrem.fromScene(es, 0.03).texture; scene.environmentIntensity = 0.4; pmrem.dispose();
  const pipeline = new THREE.RenderPipeline(renderer), col = pass(scene, camera).getTextureNode('output');
  const vig = smoothstep(1.05, 0.35, length(screenUV.sub(0.5)).mul(1.25));
  pipeline.outputNode = col.add(bloom(col, 0.38, 0.6, 1.1)).mul(vig.mul(0.55).add(0.45));
  // The first picture of a scene nothing was got ready for: what the warm pass is there to spare a visitor.
  place(camera, 'front'); const t0 = performance.now(); pipeline.render(); const call = performance.now() - t0; await gpuDone();
  window.t = {
    mode, first: { call: +call.toFixed(1), done: +(performance.now() - t0).toFixed(1) },
    async shot(name) { place(camera, name); pipeline.render(); await gpuDone(); pipeline.render(); return base64(pixels(renderer.domElement)); },
  };
} else {
  // As packages/engine/systems/ClientGraphics.ts sets the page's renderer up.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  // What three makes, for the test to count. Every shader it builds from nodes: for which thing's own
  // material, and for which kind of picture (the shadow maps are drawn with a material of three's in
  // place of the thing's; any other kind is told by what it is drawn into). Every pipeline it asks the
  // GPU for: waited for or in the background, and its label, which ends in the id of its material.
  // Every texture the scene hands over ahead of its material. `refuse` counts down to the pipeline of one of
  // the scene's materials, asked for in the background, that the test has the GPU refuse.
  const built = [], pipelines = [];
  let handed = 0, refuse = 0, ofTheScene = () => false;
  renderer.debug.onNodeBuilderCreated = (_builder, renderObject) => built.push({ material: renderObject.object.material, kind: renderObject.material.isShadowPassMaterial ? 'shadows' : renderObject.context.stateKey });
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const real = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (descriptor) { pipelines.push({ background: name === 'createRenderPipelineAsync', label: String(descriptor.label ?? '') }); if (name === 'createRenderPipelineAsync' && refuse > 0 && ofTheScene(String(descriptor.label ?? '')) && (refuse -= 1) === 0) return Promise.reject(new DOMException('refused by the test', 'OperationError')); return real.call(this, descriptor); };
  }
  const initTexture = renderer.initTexture.bind(renderer);
  renderer.initTexture = (texture) => { handed += 1; return initTexture(texture); };
  await renderer.init();
  // The test answers the scene's request for ./materials with a stand-in (see scene.mjs).
  const { createInteriorScene } = await import('mv-engine/sandbox/scene.ts');
  const { Avatar } = await import('mv-engine/extras/avatar/Avatar.ts');
  const reports = [];
  // What packages/engine/systems/ClientInteriors.ts hands over for the warm pass: a person who is nobody.
  const spare = new Avatar('', 0); spare.stand('inside');
  const scene = createInteriorScene(renderer, (kind, about, message) => reports.push([kind, about, message]), spare.object);
  // The stand-in mirror: what packages/engine/sandbox/mirror.ts will be to the scene.
  const fresh = [];
  const mirror = { root: new THREE.Group(), envRoot: new THREE.Group(), alive: { tex: () => undefined, uni: () => undefined, buf: () => undefined, ...scene.special }, compute: { prepare() {}, run() {}, dispose() {} }, takeNewMaterials: () => fresh.splice(0), lightsVersion: 1, apply() {}, applyState() {}, dispose() {} };
  scene.attach(mirror);
  globalThis.__tables = {
    street: (alive) => alive.sceneColor().add(alive.bloom(alive.sceneColor(), 0.38, 0.6, 1.1)),
    inverted: (alive) => vec3(1).sub(alive.sceneColor().rgb.min(1)),
    greedy: (alive) => { let sum = alive.sceneColor(); for (let i = 0; i < 6; i++) sum = sum.add(alive.bloom(alive.sceneColor(), 0.1, 0.5, 1)); return sum; },
    sky: () => mix(vec3(0.3, 0.02, 0.02), vec3(0.02, 0.02, 0.3), screenUV.y),
    thief: (alive) => alive.sceneColor(),
    far: (alive) => vec3(alive.sceneDepth(null).div(10)),
    place: (alive) => alive.scenePosition(null).div(10).add(0.5),
    looking: (alive) => alive.mirror(0, 0.5, null),
  };
  const made = build((y, resolution, distort) => scene.special.mirror(y, resolution, distort), count, lit);
  const rgb = (c) => [c.r, c.g, c.b];
  const world = (over = {}) => ({ k: 'world', tone: 'aces', fog: [2, FOG.r, FOG.g, FOG.b, 0.02, 0], background: rgb(BACKGROUND), envBackground: rgb(ENV_BACKGROUND), backgroundNode: null, env: 1, post: [{ o: 'standin', s: 'street' }], ...over, num: { exposure: 1, environmentIntensity: 0.4, envBlur: 0.03, shadows: 1, vignette: 0.55, grain: 0, ...over.num } });
  // A material the scene has not taken yet is not admitted yet either.
  ofTheScene = (label) => made.materials.some((m) => label.endsWith(`_${m.id}`));
  const visible = () => made.materials.filter((m) => m.visible && !fresh.includes(m)).length;
  /** Of what three built since `from`: the units (a material of the scene's, in one kind of picture), and how many builds were of other things (the last steps, the environment). */
  const builtSince = (from) => {
    const mine = built.slice(from).filter((b) => made.materials.includes(b.material));
    return { units: [...new Set(mine.map((b) => `${b.material.id} in ${b.kind}`))], builds: mine.length, otherBuilds: built.length - from - mine.length };
  };
  /** Of the pipelines asked for since `from`: those of the scene's materials and of the shadow maps, by whether the frame waited for them, and the labels of the rest. */
  const askedSince = (from) => {
    const ids = new Set(made.materials.map((m) => String(m.id)));
    const mine = (p) => p.label.includes('ShadowMaterial') || ids.has(p.label.slice(p.label.lastIndexOf('_') + 1));
    const all = pipelines.slice(from);
    return { waited: all.filter((p) => mine(p) && !p.background).length, background: all.filter((p) => mine(p) && p.background).length, others: all.filter((p) => !mine(p)).map((p) => p.label.replace('renderPipeline_', '')) };
  };

  /** One step of the warm pass in the next frame, and what it cost and made. */
  const step = async () => {
    await nextFrame();
    const before = visible(), state = JSON.stringify(readState(renderer)), b0 = built.length, p0 = pipelines.length, h0 = handed, t0 = performance.now();
    scene.warmStep(camera);
    const ms = performance.now() - t0;
    return { ms: +ms.toFixed(1), admitted: visible() - before, stateKept: JSON.stringify(readState(renderer)) === state, ...builtSince(b0), ...askedSince(p0), handed: handed - h0, warm: scene.warm };
  };
  /** What a run of steps came to. */
  const summed = (steps) => {
    const sum = (key) => steps.reduce((a, s) => a + s[key], 0);
    return {
      steps: steps.length, warm: scene.warm, restless: scene.restless, mostAdmitted: Math.max(...steps.map((s) => s.admitted)), longestMs: Math.max(...steps.map((s) => s.ms)), totalMs: +sum('ms').toFixed(1), stateKept: steps.every((s) => s.stateKept), visible: visible(), of: made.materials.length, list: steps.map((s) => s.ms), admits: steps.map((s) => s.admitted).join(''),
      // What each step built: the most units in one step, the units in all, and a step that did more than one.
      mostUnits: Math.max(...steps.map((s) => s.units.length)), units: sum('builds') === 0 ? 0 : new Set(steps.flatMap((s) => s.units)).size, crowded: steps.find((s) => s.units.length > 1)?.units ?? [],
      // The shaders three built of the scene's materials: in all, and the most in one step. And those of other things (the last steps, the environment).
      builds: sum('builds'), mostBuilds: Math.max(...steps.map((s) => s.builds)), otherBuilds: sum('otherBuilds'), mostOtherBuilds: Math.max(...steps.map((s) => s.otherBuilds)),
      waited: sum('waited'), background: sum('background'),
      // Textures handed over by step.
      handed: steps.map((s) => s.handed).join(''),
      // After how many of the steps the scene said it was warm.
      warmSteps: steps.filter((s) => s.warm).length,
    };
  };
  let tables = 0;
  /** The people inside, and the street they are compared with: the world as packages/engine/systems/ClientGraphics.ts draws it, with nothing in it. */
  const people = [], street = new THREE.Scene();
  /** A light that comes and goes. */
  const turned = new THREE.PointLight(0xff8040, 10, 8, 2); turned.position.set(-2, 2, 2);

  window.t = {
    mode, reports, scene, mirror, made, renderer, camera,
    state: () => readState(renderer),
    flies: () => scene.flies,
    visible,
    /** Hands everything to the scene as a batch would. `withMirror` false keeps the road back. */
    add(withRoad = true) {
      const road = made.things[0];
      for (const thing of made.things) if (withRoad || thing !== road) mirror.root.add(thing);
      for (const one of made.cards) mirror.envRoot.add(one);
      fresh.push(...(withRoad ? made.materials : made.materials.slice(1)), ...made.cards.map((c) => c.material));
      scene.other(world());
    },
    addRoad() { mirror.root.add(made.things[0]); fresh.push(made.materials[0]); },
    world(over) { scene.other(world(over)); },
    other(item) { scene.other(item); },
    /** Runs the warm pass a frame at a time until the scene says it is warm. What each step cost and admitted. */
    async warm(view = 'front', most = 400) {
      place(camera, view);
      const steps = [];
      for (let i = 0; i < most; i++) {
        steps.push(await step());
        if (scene.warm) break;
      }
      return summed(steps);
    },
    /** Runs `n` steps of the warm pass, a frame each, however far that gets. */
    async steps(n, view = 'front') {
      place(camera, view);
      for (let i = 0; i < n; i++) { await nextFrame(); scene.warmStep(camera); }
      return { warm: scene.warm, ...askedSince(0) };
    },
    /**
     * Runs `n` steps of the warm pass, a frame each, as `steps` does, and says what they came to as
     * `warm` does. With `change`, the program changes something before every step, as one with a
     * timer of its own would: 'post' sends another table for the final colour (the same glow, and a
     * table like no other before), 'lights' has a light come or go.
     */
    async run(n, change = null, view = 'front') {
      place(camera, view);
      const steps = [];
      for (let i = 0; i < n; i++) {
        if (change === 'post') scene.other(world({ post: [{ o: 'standin', s: 'street', n: (tables += 1) }] }));
        if (change === 'lights') { if (turned.parent) mirror.root.remove(turned); else mirror.root.add(turned); mirror.lightsVersion += 1; }
        steps.push(await step());
      }
      return summed(steps);
    },
    /** The GPU refuses the `n`th pipeline of a material of the scene that is asked for in the background from now on. */
    refuse(n) { refuse = n; },
    /** A clear pane whose colour is a tenth of the distance to what lies behind it. */
    addReader(x, z, width) {
      const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }); material.colorNode = vec3(scene.special.sceneDepth(null).div(10));
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, 4), material); mesh.position.set(x, 2, z); mirror.root.add(mesh); fresh.push(material); made.materials.push(material); made.things.push(mesh);
    },
    enter() { scene.enter(); },
    leave() { scene.leave(); },
    /** Draws `n` pictures, one an animation frame, and says how long each took: the call, and until the GPU had done it. */
    async frames(n, view = 'front') {
      place(camera, view);
      const out = [];
      for (let i = 0; i < n; i++) {
        await nextFrame();
        const b0 = built.length, p0 = pipelines.length, t0 = performance.now();
        scene.render(camera);
        const call = performance.now() - t0;
        await gpuDone();
        out.push({ call: +call.toFixed(1), done: +(performance.now() - t0).toFixed(1), visible: visible(), of: made.materials.length, ...builtSince(b0), ...askedSince(p0) });
      }
      return out;
    },
    async shot(name) { place(camera, name); scene.render(camera); await gpuDone(); scene.render(camera); return base64(pixels(renderer.domElement)); },
    /** Where the red box, the blue ball and the post's bright top are on the canvas from a view, and where the mirror should show them. */
    marks(name) { place(camera, name); return { red: onCanvas(camera, RED), blue: onCanvas(camera, BLUE), top: onCanvas(camera, [-0.5, 3.8, -5]) }; },
    /** One more view: the test moves the camera with these. */
    view(name, eye, at, fov) { VIEWS[name] = [eye, at, fov]; },
    /** A new light: the mirror says so by its number. */
    addLight() { const light = new THREE.PointLight(0x80ff80, 20, 10, 2); light.position.set(2, 2, 2); mirror.root.add(light); mirror.lightsVersion += 1; },
    /** One more thing with a material of its own, as a program adds one later. */
    addThing(x) { const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.4 }); material.colorNode = vec3(0.9, 0.9, 0.1).mul(sin(positionWorld.x.mul(11 + x)).mul(0.5).add(0.5)); const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), material); mesh.position.set(x, 0.4, 2); mesh.castShadow = mesh.receiveShadow = true; mirror.root.add(mesh); fresh.push(material); made.materials.push(material); },
    /**
     * ONE more material, on `n` things whose geometries each have an attribute of a name no other has:
     * three builds a shader for each of them. They cast and receive shadows.
     */
    addLayouts(n) {
      const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.5 }); material.colorNode = vec3(0.2, 0.8, 0.9).mul(sin(positionWorld.z.mul(5)).mul(0.5).add(0.5));
      for (let i = 0; i < n; i++) {
        const geometry = new THREE.BoxGeometry(0.3, 0.3, 0.3); geometry.setAttribute(`own${i}`, new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count), 1));
        const mesh = new THREE.Mesh(geometry, material); mesh.position.set((i % 8) * 0.5 - 2, 0.3 + Math.floor(i / 8) * 0.5, 4); mesh.castShadow = mesh.receiveShadow = true; mirror.root.add(mesh); made.things.push(mesh);
      }
      fresh.push(material); made.materials.push(material);
    },
    /** A thing with a material of its own, both in what it does to its points and in its colour, that is drawn into the pass of `slot` alone. With `mirrored` it shows the mirror too. */
    addToPass(slot, [x, y, z], color, mirrored = false) {
      const material = new THREE.MeshBasicNodeMaterial(), own = 10 * slot + x + made.materials.length;
      material.positionNode = positionLocal.mul(sin(positionLocal.y.mul(own)).mul(0.05).add(1));
      material.colorNode = vec3(...color).mul(sin(positionWorld.y.mul(own)).mul(0.1).add(0.9));
      if (mirrored) material.colorNode = material.colorNode.add(scene.special.mirror(MIRROR_Y, 0.5, null).rgb.mul(0.05));
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material); mesh.position.set(x, y, z); mesh.layers.set(slot); mesh.castShadow = mesh.receiveShadow = true; mirror.root.add(mesh); fresh.push(material); made.materials.push(material);
    },
    /** A floor in the pass of `slot` that is all mirror. */
    addPoolToPass(slot) {
      const material = new THREE.MeshBasicNodeMaterial(); material.colorNode = scene.special.mirror(MIRROR_Y, 0.5, null).rgb;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), material); mesh.rotation.x = -Math.PI / 2; mesh.position.y = MIRROR_Y; mesh.layers.set(slot); mirror.root.add(mesh); fresh.push(material); made.materials.push(material);
    },
    /** Before all else in the view called 'screen', what a colour pass drawn through the eye holds there; for a depth pass, one number of it. `settings` are those of the scene's `passTexture`. */
    addScreen(depth, settings) {
      const held = scene.special.passTexture(depth, settings), material = new THREE.MeshBasicNodeMaterial();
      material.colorNode = depth ? vec3(textureLoad(held, ivec2(4, 4)).x) : texture(held, screenUV).rgb;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(depth ? 0.1 : 8, depth ? 0.1 : 5), material); mesh.position.set(0, 1.5, 5); mirror.root.add(mesh); fresh.push(material); made.materials.push(material);
    },
    /** Where points of the scene are on the canvas from a view. */
    where(name, points) { place(camera, name); return points.map((point) => onCanvas(camera, point).itself); },
    /** A new thing whose one material reads three textures of `side` x `side` texels. */
    addTextured(side, x) { const tex = () => { const t = new THREE.DataTexture(new Uint8Array(side * side * 4).fill(180), side, side); t.needsUpdate = true; return t; }; const material = new THREE.MeshStandardNodeMaterial({ map: tex(), roughnessMap: tex(), emissiveMap: tex() }); const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material); mesh.position.set(x, 1, 3); mirror.root.add(mesh); fresh.push(material); made.materials.push(material); },
    /** Somebody comes inside at [x, z], turned by `yaw`, in the colours of `identity`, and has stood there for a while. The program knows them or does not. */
    addPerson(x, z, yaw = 0, identity = '88886000', known = true) {
      const person = new Avatar(identity, 1.5), position = new THREE.Vector3(x, 0, z), rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      for (let i = 0; i < 30; i++) person.drive({ position, head: { position: new THREE.Vector3(x, 1.6, z), rotation }, left: null, right: null }, 1 / 60, false);
      person.stand('inside'); person.place = known ? scene.known : scene.people; person.place.add(person.object); people.push(person);
    },
    removePeople() { for (const person of people.splice(0)) { person.object.removeFromParent(); person.dispose(); } },
    /** Draws something that stands on the street's land, once. The land is the page's own and stays on the graphics card from then on, whoever comes and goes. */
    async loadLand() {
      const { raised } = await import('mv-engine/extras/world/relief.ts');
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), raised(new THREE.MeshBasicNodeMaterial()));
      mesh.frustumCulled = false;
      street.add(mesh); renderer.render(street, camera); await gpuDone(); street.remove(mesh);
      mesh.geometry.dispose(); mesh.material.dispose();
    },
    /** The same people on the street, before a ground of one colour, in the numbers the screen shows. */
    async onStreet(name, color) {
      street.background = new THREE.Color().setRGB(...color, THREE.LinearSRGBColorSpace);
      for (const person of people) { person.stand('street'); street.add(person.object); }
      place(camera, name); renderer.render(street, camera); await gpuDone(); renderer.render(street, camera);
      const got = base64(pixels(renderer.domElement));
      for (const person of people) { person.stand('inside'); person.place.add(person.object); }
      return got;
    },
    /** A plain pane of the program's, `width` by 4 m, seen through if its opacity is below 1. */
    addPane(x, z, width, color, opacity = 1) {
      const material = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color().setRGB(...color, THREE.LinearSRGBColorSpace), transparent: opacity < 1, opacity, depthWrite: opacity === 1 });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, 4), material); mesh.position.set(x, 2, z); mirror.root.add(mesh); fresh.push(material); made.materials.push(material); made.things.push(mesh);
    },
    /** Holds the clock that everything which moves by itself goes by, or lets it go on with null. */
    hold(at) { const real = Performance.prototype.now; performance.now = at === null ? () => real.call(performance) : () => at; },
    /** How many textures and shader programs the renderer holds. */
    holds: () => ({ textures: renderer.info.memory.textures, programs: renderer.info.memory.programs }),
    freeSpare() { spare.dispose(); },
    /** As packages/engine/sandbox/program.ts frees an interior: the scene, then everything the mirror made. */
    dispose() { scene.dispose(); for (const material of made.materials) material.dispose(); for (const thing of made.things) thing.geometry?.dispose(); },
  };
}
window.t.ready = true;
