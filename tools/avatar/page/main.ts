// The page in which ../look.mjs takes its pictures: a sculpt as clay, and what became of it, worked out, painted and drawn by the same code as in Lobby, so
// that whoever makes an avatar sees what everybody will see.
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, dot, float, max, normalWorld, oneMinus, positionWorld, pow, uniform, vec4 } from 'three/tsl';
import { animations } from '../../../packages/engine/extras/avatar/AvatarAnimations';
import { Pose } from '../../../packages/engine/extras/avatar/AvatarPose';
import { createRig, type Rig } from '../../../packages/engine/extras/avatar/AvatarSkeleton';
import { stock } from '../../../packages/engine/extras/avatar/EmoteKit';
import { Pictures } from '../../../packages/engine/extras/paint/Pictures';
import { SculptFigure } from '../../../packages/engine/extras/sculpt/SculptFigure';
import { lineAt, sculptMaterials } from '../../../packages/engine/extras/sculpt/SculptMaterial';
import { STILL, SculptModel } from '../../../packages/engine/extras/sculpt/SculptModel';
import { planFile } from '../../../packages/engine/extras/sculpt/SculptPlan';
import { display } from '../../../packages/engine/extras/world/display';

type Vec3 = THREE.Node<'vec3'>;
interface Shot { kind: string; label: string; from: number[]; to: number[]; pose?: string; time?: number; along?: { bone: string; at: number[] }; marks?: { text: string; dye: string; at: number[] }[] }

const served = async (name: string) => (await fetch(`/served/${name}`)).arrayBuffer();
const info = (await (await fetch('/served/info')).json()) as { parts: { dye: number; points: number; corners: number }[]; bare: boolean; painted: boolean };
// A headless browser may take a moment to find the graphics card, and what it gave before is lost.
for (let i = 0; i < 10; i++) {
  const probe = document.createElement('canvas').getContext('webgl2');
  await new Promise((done) => setTimeout(done, 400));
  if (probe && !probe.isContextLost()) break;
}
const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: location.search === '?webgl' });
// As on the street: what a material ends with are the numbers of the screen.
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
await renderer.init();
document.body.append(renderer.domElement);

/** Clay is lit from where one looks, from above and a little from the right, so that every side of it can be judged. */
const lamp = uniform(new THREE.Vector3());
const clay = new THREE.NodeMaterial();
clay.side = THREE.DoubleSide;
{
  const facing = normalWorld.normalize(), eye = cameraPosition.sub(positionWorld).normalize(), colour = attribute('dye', 'vec3') as unknown as Vec3;
  const lit = dot(facing, lamp).mul(0.5).add(0.5).pow(1.4).mul(0.95).add(0.12), edge = pow(oneMinus(max(dot(facing, eye), 0)), float(3)).mul(0.12);
  clay.fragmentNode = vec4(display(colour.mul(lit).add(edge) as Vec3), 1);
}
const wire = new THREE.MeshBasicNodeMaterial({ wireframe: true, transparent: true, polygonOffset: true, polygonOffsetFactor: -1 });
wire.fragmentNode = vec4(0.02, 0.02, 0.03, 0.45);

/** A colour for each point, in linear light. */
const dyed = (points: number, dyeOf: (point: number) => number) => {
  const out = new Float32Array(points * 3), color = new THREE.Color();
  for (let i = 0; i < points; i++) color.setHex(dyeOf(i)).toArray(out, i * 3);
  return new THREE.BufferAttribute(out, 3);
};
/** What can be shown. */
const things: Record<string, THREE.Object3D> = {};

if (info.parts.length) {
  const at = new Float32Array(await served('at')), normal = new Float32Array(await served('normal')), index = new Uint32Array(await served('index')), group = new THREE.Group();
  let point = 0, corner = 0;
  for (const { dye, points, corners } of info.parts) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(at.slice(point * 3, (point + points) * 3).map((n) => n / 1000), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal.slice(point * 3, (point + points) * 3), 3));
    geometry.setAttribute('dye', dyed(points, () => dye));
    geometry.setIndex(new THREE.BufferAttribute(index.slice(corner, corner + corners), 1));
    group.add(new THREE.Mesh(geometry, clay));
    point += points;
    corner += corners;
  }
  things.sculpt = group;
}

const pictures = new Pictures(false);
/** An avatar from its file, painted. */
async function modelOf(bytes: Uint8Array): Promise<SculptModel> {
  const plan = planFile(bytes);
  if (!plan) throw new Error('avatar.sculpt cannot be read. Run the step paint again.');
  const model = new SculptModel(bytes, plan.mesh, plan.sheet), wait = () => new Promise((done) => setTimeout(done, 0));
  let still: Uint8Array | undefined, done = false;
  void pictures.colours(model, STILL).then((colours) => { still = colours; done = true; });
  for (; !done; await wait()) pictures.update(renderer);
  if (!still) throw new Error('This browser cannot paint it.');
  model.colour(still);
  do {
    pictures.near(model, 1);
    pictures.update(renderer);
    await wait();
  } while (model.spot.w < 0 || !pictures.idle);
  return model;
}
/** It as it was sculpted, with its line. */
function stands(model: SculptModel): THREE.Group {
  const { skin, line } = sculptMaterials.street, body = new THREE.Mesh(model.geometry, skin), around = new THREE.Mesh(model.geometry, line);
  body.userData.spot = model.spot;
  around.userData.line = lineAt(3);
  // On the plain: there is no land here that they could stand on.
  body.userData.stands = around.userData.stands = 0;
  around.name = 'line';
  return new THREE.Group().add(body, around);
}
let moving: { root: THREE.Group; rig: Rig; figure: SculptFigure } | undefined;
if (info.bare) {
  const model = await modelOf(new Uint8Array(await served('bare'))), geometry = model.geometry.clone(), { part } = planFile(model.bytes)!.mesh, dyes = planFile(model.bytes)!.mesh.parts.map(({ dye }) => dye);
  things.cut = stands(model);
  geometry.setAttribute('dye', dyed(part.length, (i) => dyes[part[i]]));
  things.wire = new THREE.Group().add(new THREE.Mesh(geometry, clay), new THREE.Mesh(geometry, wire));
}
if (info.painted) {
  const model = await modelOf(new Uint8Array(await served('painted'))), rig = createRig(model.frame.measure), figure = new SculptFigure(model, rig, 'street'), root = new THREE.Group().add(figure.object);
  things.paint = stands(model);
  moving = { root, rig, figure };
}

const motion = (time: number, speed: number, stride: number) => ({ time, phase: (time * speed) / stride, speed, forward: speed, strafe: 0, seed: 1 });
const posed = (move: 'idle' | 'walk' | 'run', time: number, speed: number, stride: number) => { const pose = new Pose(); animations[move](pose, motion(time, speed, stride)); return pose; };
function poseOf(name: string, time: number): Pose {
  if (name === 'walk') return posed('walk', time, 1.6, 1.5);
  if (name === 'run') return posed('run', time, 5.2, 2.6);
  const idle = posed('idle', time, 0, 2.6), emote = stock.find((one) => one.name.toLowerCase() === name);
  if (!emote) return idle;
  const over = new Pose();
  emote.animate(over, emote.loop ? time % emote.duration : Math.min(time, emote.duration));
  return idle.layer(over, 1);
}

const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(24, 1, 0.02, 60), ground = new THREE.Mesh(new THREE.CircleGeometry(0.62, 64).rotateX(-Math.PI / 2), new THREE.NodeMaterial());
(ground.material as THREE.NodeMaterial).fragmentNode = vec4(0.4, 0.45, 0.49, 1);
scene.background = new THREE.Color().setRGB(0.48, 0.52, 0.56, THREE.LinearSRGBColorSpace);

/** Draws it, and gives how it is turned. */
function draw({ kind, from, to, pose, time = 0, along }: Shot): number {
  const stage = new THREE.Group(), thing = pose ? moving!.root : things[kind], eye = new THREE.Vector3().fromArray(from), at = new THREE.Vector3().fromArray(to), far = eye.distanceTo(at);
  scene.clear();
  if (pose) {
    const { rig, figure } = moving!;
    poseOf(pose, time).apply(rig);
    figure.follow();
    rig.root.updateMatrixWorld(true);
    figure.seen(far);
    // Whoever looks at a hand goes along with it. The bones are not in the stage, and in legs.
    const by = along && new THREE.Vector3().setFromMatrixPosition(rig.bones[along.bone as keyof Rig['bones']].matrixWorld).multiplyScalar(figure.model.frame.scale).sub(new THREE.Vector3().fromArray(along.at));
    if (by) for (const place of [eye, at]) place.add(by);
  }
  // They turn, and not whoever looks, so that the light comes from the same side in every view.
  const turned = Math.atan2(eye.x - at.x, -(eye.z - at.z));
  stage.rotation.y = turned;
  for (const place of [eye, at]) place.applyAxisAngle(THREE.Object3D.DEFAULT_UP, turned);
  scene.add(stage.add(thing, ground));
  if (!pose) thing.getObjectByName('line')?.traverse((line) => { line.userData.line = lineAt(far); });
  camera.position.copy(eye);
  camera.lookAt(at);
  camera.updateMatrixWorld(true);
  lamp.value.set(0.42, 0.62, 0.66).normalize().applyQuaternion(camera.quaternion);
  renderer.render(scene, camera);
  return turned;
}

/** Takes all of them, and gives them as one picture, `across` beside each other. */
async function take({ shots, across, wide, high }: { shots: Shot[]; across: number; wide: number; high: number }): Promise<string> {
  const all = document.createElement('canvas'), pen = all.getContext('2d')!;
  [all.width, all.height] = [Math.min(across, shots.length) * wide, Math.ceil(shots.length / across) * high];
  pen.font = '600 20px sans-serif';
  pen.lineJoin = 'round';
  renderer.setPixelRatio(1);
  renderer.setSize(wide, high);
  camera.aspect = wide / high;
  camera.updateProjectionMatrix();
  pen.fillStyle = '#7b858f';
  pen.fillRect(0, 0, all.width, all.height);
  for (const [i, shot] of shots.entries()) {
    const x = (i % across) * wide, y = Math.floor(i / across) * high;
    // Bones are sent to the graphics card once in a frame.
    await new Promise(requestAnimationFrame);
    const turned = draw(shot);
    // Some browsers draw nothing if they are given the canvas itself.
    const image = new Image();
    image.src = renderer.domElement.toDataURL();
    await image.decode();
    pen.drawImage(image, x, y);
    for (const { text, dye, at } of shot.marks ?? []) {
      const spot = new THREE.Vector3().fromArray(at).applyAxisAngle(THREE.Object3D.DEFAULT_UP, turned).project(camera), place = [x + ((spot.x + 1) / 2) * wide + 5, y + ((1 - spot.y) / 2) * high + 7] as const;
      if (Math.abs(spot.x) > 1 || Math.abs(spot.y) > 1) continue;
      pen.lineWidth = 5;
      pen.strokeStyle = '#111';
      pen.strokeText(text, ...place);
      pen.fillStyle = dye;
      pen.fillText(text, ...place);
    }
    pen.fillStyle = '#fff';
    pen.fillText(shot.label, x + 12, y + 28);
  }
  return all.toDataURL('image/png');
}
Object.assign(globalThis, { take });
