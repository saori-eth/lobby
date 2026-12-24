// What a page works out of a sculpted avatar's file (../extras/sculpt/SculptPlan.ts), and the bones it moves on (SculptSkeleton.ts), without a graphics card.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';
import { figure, joints, paint } from './sculpts.mjs';

globalThis.location ??= new URL('http://localhost/');
const THREE = await import('three');
const { groupNames, packSculpt, strokesOf, unpackSculpt } = await import('../extras/sculpt/SculptCode.ts');
const { planFile } = await import('../extras/sculpt/SculptPlan.ts');
const { WIDE } = await import('../extras/paint/Canvas.ts');
const { SculptModel, STILL } = await import('../extras/sculpt/SculptModel.ts');
const { posed } = await import('../extras/sculpt/SculptSkeleton.ts');
const { JOINT, EYE_HEIGHT } = await import('../extras/avatar/AvatarSkeleton.ts');
const { paintPortrait } = await import('../extras/avatar/AvatarPortrait.ts');
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { Mount, rearedEye } = await import('../extras/avatar/Mount.ts');
const { compileMount } = await import('../extras/avatar/MountDesign.ts');
const { mountSample } = await import('../extras/avatar/MountSamples.ts');

const made = figure(24), bytes = packSculpt({ ...made, paint: strokesOf(paint, groupNames(made.parts)) }), sculpt = unpackSculpt(bytes), { mesh, sheet } = planFile(bytes);
const model = new SculptModel(bytes, mesh), { frame } = model;
model.colour(new Uint8Array(STILL * STILL * 4).fill(200));
const design = { body: 'humanoid', scale: new THREE.Vector3().setScalar(frame.scale), legless: false, bytes: bytes.length, code: 'sculpt:test', geometry: model.geometry, triangles: model.triangles, sculpt: model };
const at = (list, i) => new THREE.Vector3().fromArray(list, i * 3);

test('somebody is as tall as they are drawn, whatever legs they have', () => {
  for (const legs of [{}, { hip: [90, 760, 0], knee: [100, 430, 0] }]) {
    const short = packSculpt({ ...made, joints: { ...joints, ...legs }, paint: strokesOf(paint, groupNames(made.parts)) }), one = new SculptModel(short, planFile(short).mesh);
    const { place, bones, much } = one.mesh, turned = posed(one.frame, () => {});
    let high = 0;
    for (let i = 0; i < place.length / 3; i++) {
      const drawn = new THREE.Vector3();
      for (let k = 0; k < 4; k++) if (much[i * 4 + k]) drawn.addScaledVector(at(place, i).applyMatrix4(turned[bones[i * 4 + k]]), much[i * 4 + k] / 255);
      high = Math.max(high, drawn.y * one.frame.scale);
    }
    assert.ok(Math.abs(one.tall - high) < 0.01, `${one.tall} m, and drawn ${high} m high at a scale of ${one.frame.scale}`);
  }
});

test('the picture has a place of its own for every triangle', () => {
  assert.equal(mesh.index.length, sculpt.index.length);
  assert.ok(mesh.spot.every((n) => n >= 0 && n <= 1));
  const count = 1024, taken = new Uint8Array(count * count);
  let [covered, twice] = [0, 0];
  for (let t = 0; t < mesh.index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [mesh.spot[mesh.index[t + k] * 2] * count, mesh.spot[mesh.index[t + k] * 2 + 1] * count]);
    const side = ([ax, ay], [bx, by], x, y) => (bx - ax) * (y - ay) - (by - ay) * (x - ax), way = Math.sign(side(a, b, ...c));
    assert.notEqual(way, 0);
    for (let y = Math.floor(Math.min(a[1], b[1], c[1])); y < Math.max(a[1], b[1], c[1]); y++) for (let x = Math.floor(Math.min(a[0], b[0], c[0])); x < Math.max(a[0], b[0], c[0]); x++) {
      if ([[a, b], [b, c], [c, a]].some(([p, q]) => side(p, q, x + 0.5, y + 0.5) * way <= 0)) continue;
      covered++;
      if (taken[y * count + x]++) twice++;
    }
  }
  assert.ok(covered > count * count * 0.25, `${covered} pixels are used`);
  assert.ok(twice < covered * 0.0005, `${twice} of ${covered} pixels are two triangles'`);
});

test('every stroke comes to be painted somewhere, and one that goes past the avatar is told', () => {
  assert.deepEqual(sheet.lost, []);
  assert.deepEqual(sheet.missed, []);
  const corners = sheet.corners.length / WIDE;
  assert.ok(sheet.index.every((i) => i < corners));
  const past = { on: 'coat', from: 'front', disc: [900, 1200, 20], color: '#ffffff' };
  assert.deepEqual(planFile(packSculpt({ ...made, paint: strokesOf([...paint, past], groupNames(made.parts)) })).sheet.missed, [paint.length]);
  // The steps are one after the other, and all there is.
  assert.equal(sheet.steps.reduce((next, [from, count]) => (assert.equal(from, next), from + count), 0), sheet.index.length);
});

test('a file that is damaged is no avatar', () => {
  for (const cut of [0, 1, 40, bytes.length - 1]) assert.equal(planFile(bytes.slice(0, cut)), undefined);
});

test('the bones have the measures of the character, in legs', () => {
  const { leg, joints: rest } = frame.measure;
  assert.ok(Math.abs(leg.upper + leg.lower - 0.82) < 1e-6);
  assert.ok(Math.abs(rest[JOINT.head].y * frame.scale - joints.head[1] / 1000) < 1e-6);
  const still = posed(frame, () => {}), put = (joint, [x, y, z], bone) => {
    const now = new THREE.Vector3(x, y, z).divideScalar(1000).applyMatrix4(still[JOINT[bone]]);
    assert.ok(now.distanceTo(rest[JOINT[bone]]) < 1e-6, `${joint} is at ${now.toArray()}`);
  };
  // Each joint of the sculpt is where the bone that begins there is, although the arms were sculpted halfway out and are straight out at rest.
  for (const [joint, bone] of [['neck', 'neck'], ['head', 'head'], ['shoulder', 'rightUpperArm'], ['elbow', 'rightLowerArm'], ['wrist', 'rightHand'], ['hip', 'rightUpperLeg'], ['knee', 'rightLowerLeg'], ['ankle', 'rightFoot']]) put(joint, joints[joint], bone);
  assert.ok(Math.abs(rest[JOINT.rightHand].y - rest[JOINT.rightUpperArm].y) < 1e-9);
});

test('with the arms back where they were sculpted the mesh is as it was', () => {
  const back = posed(frame, ({ bones }) => {
    bones.rightUpperArm.quaternion.copy(frame.arms[1]).invert();
    bones.leftUpperArm.quaternion.copy(frame.arms[0]).invert();
  });
  let most = 0;
  for (let i = 0; i < mesh.part.length; i++) {
    const was = at(mesh.place, i), now = new THREE.Vector3();
    for (let k = i * 4; k < i * 4 + 4; k++) now.addScaledVector(was.clone().applyMatrix4(back[mesh.bones[k]]), (mesh.much[k] / 255) * frame.scale);
    most = Math.max(most, now.distanceTo(was));
  }
  // The elbows are not quite straight in the sculpt, and here they are.
  assert.ok(most < 0.03, `${most} m`);
});

test('whoever wears it stands, crouches and looks out of the same eyes as everybody', () => {
  const avatar = new Avatar('12'.repeat(32), 0, true), up = new THREE.Quaternion();
  avatar.wear(design);
  const drive = (height) => {
    for (let i = 0; i < 90; i++) avatar.drive({ position: new THREE.Vector3(3, 0, 2), head: { position: new THREE.Vector3(3, height, 2), rotation: up }, left: null, right: null }, 1 / 60, false);
    return Object.fromEntries(['head', 'leftFoot', 'rightFoot'].map((name) => [name, avatar.figure.object.children[0].skeleton.bones[JOINT[name]].getWorldPosition(new THREE.Vector3()).y * frame.scale]));
  };
  const stands = drive(EYE_HEIGHT);
  assert.ok(Math.abs(stands.head - joints.head[1] / 1000) < 0.04, `the head is ${stands.head} m up`);
  const crouches = drive(EYE_HEIGHT - 0.5);
  assert.ok(crouches.head < stands.head - 0.35, `and ${crouches.head} m crouching`);
  for (const pose of [stands, crouches]) for (const foot of ['leftFoot', 'rightFoot']) assert.ok(Math.abs(pose[foot] - joints.ankle[1] / 1000) < 0.05, `${foot} is ${pose[foot]} m up`);
  assert.equal(avatar.ghost, null);
  // From a distance that whoever draws them settles they are a picture, and never in the batches, whose joints are the ordinary body's.
  avatar.detail(10, 8, 7);
  avatar.batch(10, false);
  assert.deepEqual([avatar.sprite, avatar.baked, avatar.figure], [true, false, undefined]);
  avatar.detail(6, 8, 7);
  avatar.batch(6, false);
  drive(EYE_HEIGHT);
  assert.ok(!avatar.sprite && !avatar.baked && avatar.figure);
  avatar.wear();
  assert.equal(avatar.figure, undefined);
  avatar.dispose();
});

test('whoever wears it rides as themselves, near and far off, with their hands on the grips', () => {
  const avatar = new Avatar('34'.repeat(32), 0, true), look = compileMount(mountSample(1)), mount = new Mount(look), [height, behind] = rearedEye(look, 0), grip = new THREE.Vector3(), turn = new THREE.Quaternion();
  avatar.wear(design);
  avatar.ride(mount);
  for (const [metres, rate] of [[3, 0], [40, 1 / 15], [200, 1 / 5]]) {
    avatar.detail(metres, 8, 7);
    avatar.batch(metres, false);
    avatar.rate = rate;
    // Round a wide bend, and so far that they are carried on for a while since they were last worked out.
    for (let i = 0; i < 200; i++) {
      const yaw = i / 200, feet = new THREE.Vector3(i / 20, 0, 0), head = feet.clone().add(new THREE.Vector3(Math.sin(yaw) * behind, height, Math.cos(yaw) * behind));
      avatar.drive({ position: feet, head: { position: head, rotation: turn.clone().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) }, left: null, right: null }, 1 / 60, false);
    }
    assert.ok(!avatar.sprite && !avatar.baked && !avatar.riding && avatar.figure.object.visible, `${metres} m off they have their own mesh and bones`);
    avatar.object.updateMatrixWorld(true);
    mount.object.updateMatrixWorld(true);
    const { bones } = avatar.figure.object.children[0].skeleton;
    for (const [side, hand] of [[-1, 'leftHand'], [1, 'rightHand']]) {
      assert.ok(mount.grip(side, grip, turn));
      const short = avatar.figure.object.localToWorld(bones[JOINT[hand]].getWorldPosition(new THREE.Vector3())).distanceTo(grip);
      assert.ok(short < 0.1, `${metres} m off the ${hand} is ${short.toFixed(2)} m from its grip`);
    }
  }
  avatar.ride();
  avatar.detail(40, 8, 7);
  assert.ok(avatar.sprite, 'and are a picture again once they got off');
  avatar.dispose();
});

test('a small picture of it is painted without a graphics card', () => {
  const size = 96, pixels = new Uint8ClampedArray(size * size * 4);
  paintPortrait(design, 0, size, pixels);
  const rows = Array.from({ length: size }, (_, y) => y).filter((y) => pixels.subarray(y * size * 4, (y + 1) * size * 4).some((n, i) => i % 4 === 3 && n > 127));
  // 2.4 m of it are in the picture, from 2.25 m down.
  assert.ok(Math.abs(rows[0] - ((2.25 - 1.7) / 2.4) * size) <= 2 && Math.abs(rows.at(-1) - (2.25 / 2.4) * size) <= 2, `rows ${rows[0]} to ${rows.at(-1)}`);
});
