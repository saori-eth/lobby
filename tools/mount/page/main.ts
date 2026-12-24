// What `../look.mjs` opens: it makes a mount of a file as a page does, paints it, and takes pictures of it from the sides that are asked for.
import * as THREE from 'three/webgpu';
import { float, mix, positionLocal, positionWorld, smoothstep, vec2, vec3 } from 'three/tsl';
import { compileMount, unpackMount } from '../../../packages/engine/extras/avatar/MountDesign';
import { Avatar } from '../../../packages/engine/extras/avatar/Avatar';
import { compileAvatar } from '../../../packages/engine/extras/avatar/AvatarDesign';
import { Mount, rearedEye, riderEye } from '../../../packages/engine/extras/avatar/Mount';
import { MountEffects } from '../../../packages/engine/extras/avatar/MountEffects';
import { GLOW } from '../../../packages/engine/extras/avatar/AvatarWriter';
import { kindOf, type Finish } from '../../../packages/engine/extras/avatar/MountFinish';
import { occlude } from '../../../packages/engine/extras/avatar/MountForms';
import { reduceFor, reduced } from '../../../packages/engine/extras/avatar/MeshReduction';
import { SIMPLE } from '../../../packages/engine/extras/avatar/MountBatches';
import { Pictures } from '../../../packages/engine/extras/paint/Pictures';

type Place = [number, number, number];
/** Those that show all of it, however large it is. */
const WHOLE = ['right', 'left', 'front', 'back', 'top', 'quarter', 'rear'];
/** Where the eye is, what it looks at and how wide it sees, in metres and degrees, for a mount about two metres long. */
const VIEWS: Record<string, [eye: Place, at: Place, fov: number]> = {
  right: [[4.4, 0.75, -0.05], [0, 0.6, -0.05], 27], left: [[-4.4, 0.75, -0.05], [0, 0.6, -0.05], 27], front: [[1.0, 1.05, -4.2], [0, 0.6, 0], 24], back: [[-1.0, 1.15, 4.2], [0, 0.6, 0], 24], top: [[-1.4, 3.6, 1.4], [0, 0.45, 0], 28],
  quarter: [[2.35, 1.2, -2.9], [0, 0.58, -0.08], 33], rear: [[2.3, 1.35, 2.8], [0, 0.58, 0.02], 33], ride: [[0.4, 2.15, 4.4], [0, 1.05, -1.4], 55],
  middle: [[1.6, 0.8, -0.45], [0, 0.55, -0.1], 36], nose: [[1.0, 1.25, -1.95], [0, 0.82, -0.6], 34], seat: [[0.55, 1.75, 0.95], [0, 0.85, -0.05], 42], wheel: [[1.15, 0.5, -1.2], [0, 0.38, -0.7], 34], tail: [[0.9, 1.35, 1.9], [0, 0.8, 0.45], 34],
};
const stage = (async () => {
  // A headless browser may take a moment to find the graphics card.
  let webgl = new URLSearchParams(location.search).has('webgl');
  for (let i = 0; i < 10; i++) {
    const probe = document.createElement('canvas').getContext('webgl2');
    await new Promise((done) => setTimeout(done, 400));
    if (probe && !probe.isContextLost()) break;
  }
  const { gpu } = navigator as unknown as { gpu?: { requestAdapter(): Promise<{ info: { architecture: string } } | null> } };
  let adapter = webgl ? null : await gpu?.requestAdapter();
  for (let i = 0; !webgl && !adapter && i < 40; i++) {
    await new Promise((done) => setTimeout(done, 250));
    adapter = await gpu?.requestAdapter();
  }
  // Without a graphics card WebGPU gives an empty picture, and WebGL a right one.
  webgl ||= !adapter || adapter.info.architecture === 'swiftshader';
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: webgl });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setSize(1000, 750);
  document.body.append(renderer.domElement);
  await renderer.init();
  const pictures = new Pictures(false), scene = new THREE.Scene();
  // A dusk to stand in, lighter towards the horizon, and a floor that goes over into it.
  const dome = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false }), floor = new THREE.MeshBasicNodeMaterial(), out = positionWorld.xz.length();
  dome.colorNode = mix(vec3(0.33, 0.37, 0.43), vec3(0.12, 0.15, 0.2), positionLocal.y.div(20).clamp(0, 1));
  floor.colorNode = mix(vec3(0.13, 0.14, 0.17), vec3(0.33, 0.37, 0.43), smoothstep(2, 24, out)).mul(mix(float(0.55), float(1), smoothstep(0.1, 1.1, vec2(positionWorld.x.div(0.7), positionWorld.z.div(1.35)).length())));
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), dome), new THREE.Mesh(new THREE.CircleGeometry(30, 48).rotateX(-Math.PI / 2), floor));
  return { renderer, pictures, scene };
})();

/** How it goes in the pictures: so much of what the `moves` of a recipe go by. */
export type Going = Partial<Record<'turn' | 'push' | 'brake' | 'speed' | 'slide' | 'time', number>>;
/** What is all of each (Mount), in metres and seconds. */
const FULL = { speed: 21.6, turn: 20, load: 15 }, STEP = 1 / 60;
/** Has it go so that it is at the middle, faces ahead and does what is asked for in the last of its steps, with somebody on it or without. */
function go(mount: Mount, { turn = 0, push = 0, brake = 0, speed, slide = 0, time = 0 }: Going, rider?: Avatar): void {
  // What is not asked for is as fast as it needs. Without anything it goes straight on, for one that stands may lean on its stand.
  const fast = speed === undefined ? (turn || slide || push || brake ? 12 : 6) : speed * FULL.speed, pull = (push - brake) * FULL.load, aside = Math.asin(slide), round = Math.abs(fast) > 1 ? (turn * FULL.turn) / (fast * Math.cos(aside)) : 0;
  // It sways by its clock, which begins at 0.
  const count = Math.round((Math.asin(time) / 2.5 + (4 * 2 * Math.PI) / 2.5) / STEP), eye = rearedEye(mount.design, 0), way: { at: THREE.Vector3; yaw: number; speed: number }[] = [], at = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    // From where it ends back to where it began. It is pushed or held back for the last second and a half.
    const now = fast - pull * Math.min(1.5, i * STEP), yaw = -round * i * STEP;
    way.unshift({ at: at.clone(), yaw, speed: now });
    at.add(new THREE.Vector3(Math.sin(yaw - aside), 0, Math.cos(yaw - aside)).multiplyScalar(now * STEP));
  }
  for (const { at, yaw, speed } of way) {
    if (!rider) mount.advance(STEP, speed * Math.cos(aside), speed * Math.sin(aside), round, new THREE.Vector3(-Math.sin(yaw - aside), 0, -Math.cos(yaw - aside)).multiplyScalar(speed));
    else rider.drive({ position: at, head: { position: at.clone().add(new THREE.Vector3(Math.sin(yaw) * eye[1], eye[0], Math.cos(yaw) * eye[1])), rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) }, left: null, right: null }, STEP, false);
  }
  if (!rider) mount.place(new THREE.Vector3(), 0, 1);
}
/** One that begins its clock at 0, so that two pictures of it are the same. */
function begun(design: Mount['design']): Mount {
  const { random } = Math;
  Math.random = () => 0;
  try { return new Mount(design); } finally { Math.random = random; }
}
/** Has it go, and somebody of the usual size on it if so asked. */
function set(scene: THREE.Scene, mount: Mount, going: Going, ridden: boolean): void {
  scene.getObjectByName('rider')?.removeFromParent();
  if (!ridden) return go(mount, going);
  const rider = new Avatar('5a'.repeat(32), 1, true);
  rider.wear(compileAvatar({ body: 'humanoid', look: { hair: '#6a4a36', cloth: '#3f6f8f', cut: 'crop' }, parts: [] }));
  rider.object.name = 'rider';
  scene.add(rider.object);
  rider.ride(mount, true);
  go(mount, going, rider);
}
/** What is to be seen: a mount, or a sculpt. What there is of both is looked at from the same places, as far away as the sculpt asks for. */
const show = (scene: THREE.Scene, which: 'mount' | 'sculpt') => { for (const name of ['mount', 'sculpt']) { const one = scene.getObjectByName(name); if (one) one.visible = name === which; } };
/** The mount that was made last, and the light of its lamps. */
let made: Mount | undefined, lamps: MountEffects | undefined;

const api = {
  /** Makes a sculpt that `../look.mjs` serves in pieces, in the materials of the world. Nothing of it is painted. */
  async sculpt(finishes: string[], rider?: object) {
    const { scene } = await stage, get = async (what: string) => (await fetch(`/sculpt/${what}`)).arrayBuffer();
    const [at, normal, dye, kind, index] = await Promise.all(['at', 'normal', 'dye', 'kind', 'index'].map(get)), geometry = new THREE.BufferGeometry(), places = new Float32Array(at).map((n) => n * 0.001), count = places.length / 3;
    const color = new THREE.Color(), colors = new Float32Array(count * 3), dyes = new Uint32Array(dye), kinds = new Uint8Array(kind), surface = new Float32Array(count * 2), weights = new Float32Array(count * 4), told = finishes.map((finish) => (finish === 'glow' ? GLOW : kindOf(finish as Finish)));
    for (let i = 0; i < count; i++) {
      color.setHex(dyes[i]).toArray(colors, i * 3);
      surface[i * 2] = told[kinds[i]];
      surface[i * 2 + 1] = weights[i * 4] = 1;
    }
    for (const [name, values, wide] of [['position', places, 3], ['normal', new Float32Array(normal), 3], ['dye', colors, 3], ['surface', surface, 2], ['skinWeight', weights, 4], ['skinIndex', new Uint16Array(count * 4), 4]] as const) geometry.setAttribute(name, new THREE.BufferAttribute(values, wide));
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
    occlude(geometry, () => false);
    // It stands where a mount does: on the one joint of the simplest there is.
    const mount = begun(compileMount({ parts: [{ color: '#808080', box: [0, 500, 0, 100, 100, 100] }], paint: [], rider }));
    set(scene, mount, {}, !!rider);
    (mount.object.children[0] as THREE.SkinnedMesh).geometry = geometry;
    mount.object.name = 'sculpt';
    scene.add(mount.object);
  },
  /** Makes the mount of a file as others would get it: packed and unpacked. Gives what it comes to, or says what is wrong with it. */
  async make(source: unknown, going: Going = {}, ridden = false) {
    const { renderer, pictures, scene } = await stage, own = compileMount(source), design = unpackMount(own.code);
    if (!design) throw new Error('It does not unpack.');
    if (design.code !== own.code) throw new Error('It is another one after it was packed.');
    scene.getObjectByName('mount')?.removeFromParent();
    const since = performance.now(), { model } = design, triangles = design.geometry.index!.count / 3, built = performance.now() - since;
    const mount = (made = begun(design));
    set(scene, mount, going, ridden);
    scene.add(mount.object);
    // They hide what is behind them, so they are lit where it is ridden or goes, and dark where it is looked at.
    if (!lamps && (ridden || Object.keys(going).length)) scene.add((lamps = new MountEffects()).object);
    const canvas = await model?.sheet();
    if (model) for (let i = 0; i < 2000 && (i < 2 || !pictures.idle); i++) {
      pictures.near(model, 1);
      pictures.update(renderer);
      await new Promise((done) => setTimeout(done));
    }
    return { bytes: own.bytes, triangles, built, steps: canvas?.steps.length, work: canvas && Math.round(canvas.steps.reduce((sum, [, , work]) => sum + work, 0)), notes: canvas?.notes, backend: (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'WebGL 2' : 'WebGPU' };
  },
  /** The mount or the sculpt from a side, as a PNG. */
  async view(name: string | [eye: Place, at: Place, fov: number], wide = 1000, high = 750, plain = false, which: 'mount' | 'sculpt' = 'mount'): Promise<string> {
    const { renderer, scene } = await stage, [from, to, fov] = typeof name === 'string' ? VIEWS[name] : name, camera = new THREE.PerspectiveCamera(fov, wide / high, 0.05, 80), mount = scene.getObjectByName(which);
    show(scene, which);
    const eye = new THREE.Vector3(...from), at = new THREE.Vector3(...to);
    // The camera goes with the eyes of the rider: higher over who stands, and lower over who lies.
    if (name === 'ride' && made) for (const one of [eye, at]) one.y += riderEye(made.design);
    if (WHOLE.includes(name as string)) {
      // Whoever stands on it is seen from head to foot.
      const all = new THREE.Box3().setFromObject(scene.getObjectByName('sculpt') ?? mount!, true), rider = scene.getObjectByName('rider');
      if (rider) all.union(new THREE.Box3().setFromObject(rider, true));
      const { center, radius } = all.getBoundingSphere(new THREE.Sphere()), by = radius / (rider ? 1.15 : 1.26);
      eye.sub(at).multiplyScalar(by).add(center);
      at.copy(center);
    }
    camera.position.copy(eye);
    camera.lookAt(at);
    renderer.setSize(wide, high);
    const skin = mount!.children[0] as THREE.SkinnedMesh, worn = skin.material;
    if (plain) skin.material = new THREE.MeshNormalNodeMaterial();
    if (made) lamps?.update([made], eye, STEP);
    renderer.render(scene, camera);
    skin.material = worn;
    return renderer.domElement.toDataURL('image/png');
  },
  /** The mount as large as it is on a screen 1080 pixels high, `metres` away from the eye of somebody who walks, with the few triangles that the street draws it with from there: all it has if `most` is 0. */
  async away(metres: number, turn: number, wide: number, high: number, most = SIMPLE): Promise<string> {
    const { renderer, scene } = await stage, camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 200), skin = scene.getObjectByName('mount')!.children[0] as THREE.SkinnedMesh, near = skin.geometry;
    show(scene, 'mount');
    const simple = most ? reduced(near, most, true) ?? (reduceFor(Infinity), reduced(near, most, true)!) : near;
    camera.position.set(Math.sin(turn) * metres, 1.7, -Math.cos(turn) * metres);
    camera.lookAt(0, 0.8, 0);
    camera.setViewOffset(1920, 1080, 960 - wide / 2, 540 - high / 2, wide, high);
    renderer.setSize(wide, high);
    // The street reads its joints out of it, and here the graphics card does, which wants whole numbers.
    if (most) { const { skinIndex } = (skin.geometry = simple).attributes; skin.geometry.setAttribute('skinIndex', new THREE.BufferAttribute(Uint16Array.from(skinIndex.array), 4)); }
    renderer.render(scene, camera);
    skin.geometry = near;
    return renderer.domElement.toDataURL('image/png');
  },
  /** The two pictures that were painted, as PNGs. */
  async sheets(): Promise<string[]> {
    const { renderer, pictures } = await stage, sheet = pictures.sheet!, size = sheet.width;
    return Promise.all([0, 1, 2].map(async (which) => {
      // The third is how much light there is, which the first has in its last number.
      const i = which % 2;
      const pixels = new Uint8Array((await renderer.readRenderTargetPixelsAsync(sheet, 0, 0, size, size, i)).buffer), canvas = document.createElement('canvas'), pen = canvas.getContext('2d')!, image = pen.createImageData(size, size);
      canvas.width = canvas.height = size;
      image.data.set(pixels.subarray(0, image.data.length));
      for (let k = 3; k < image.data.length; k += 4) {
        if (which === 2) image.data[k - 1] = image.data[k - 2] = image.data[k - 3] = image.data[k];
        image.data[k] = 255;
      }
      pen.putImageData(image, 0, 0);
      return canvas.toDataURL('image/png');
    }));
  },
  views: Object.keys(VIEWS),
};
declare global { interface Window { look: typeof api } }
window.look = api;
