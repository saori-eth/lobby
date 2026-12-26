// Riders and mounts that are some way off (../extras/avatar/RidingPose.ts, AvatarBatches.ts, MountBatches.ts and
// ../systems/ClientCrowd.ts), without a renderer: what is written for the graphics card is put together again here, as the shaders do, and
// compared with what the nearest are drawn by. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';

import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { AvatarBatches } = await import('../extras/avatar/AvatarBatches.ts');
const { compileAvatar } = await import('../extras/avatar/AvatarDesign.ts');
const { bodySample } = await import('../extras/avatar/AvatarBodies.ts');
const { samples } = await import('../extras/avatar/AvatarSamples.ts');
const { stressDesign } = await import('../extras/avatar/AvatarStress.ts');
const { JOINT, JOINTS } = await import('../extras/avatar/AvatarSkeleton.ts');
const { animations } = await import('../extras/avatar/AvatarAnimations.ts');
const { reduceFor, reduced } = await import('../extras/avatar/MeshReduction.ts');
const { Mount, rearedEye } = await import('../extras/avatar/Mount.ts');
const { MountBatches, SIMPLE } = await import('../extras/avatar/MountBatches.ts');
const { compileMount } = await import('../extras/avatar/MountDesign.ts');
const { MountEffects } = await import('../extras/avatar/MountEffects.ts');
const { mountSample } = await import('../extras/avatar/MountSamples.ts');

const UP = new THREE.Vector3(0, 1, 0), half = THREE.DataUtils.fromHalfFloat;
const everything = { intersectsSphere: () => true };

/** Where somebody is `t` seconds into a ride that has all of it in turn: a bend one way and the other, a slide, and the front wheel up. */
function ride(design, t, drive) {
  const bend = Math.sin(t * 1.3), speed = 12 + 4 * Math.sin(t * 0.7);
  drive.yaw = (drive.yaw ?? 0) + (bend * 2.2) / 60;
  const slide = Math.max(0, Math.sin(t * 0.8)) * 0.6, rear = Math.max(0, Math.sin(t * 0.9 + 2)) * 0.6;
  const way = new THREE.Vector3(0, 0, -1).applyAxisAngle(UP, drive.yaw + slide), [height, behind] = rearedEye(design, rear);
  drive.position.addScaledVector(way, speed / 60);
  drive.head.rotation.setFromAxisAngle(UP, drive.yaw);
  drive.head.position.copy(drive.position).add(new THREE.Vector3(Math.sin(drive.yaw) * behind, height, Math.cos(drive.yaw) * behind));
}
const drive = () => ({ position: new THREE.Vector3(), head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() }, left: null, right: null });

function rider(drawing, look, far = 0) {
  const avatar = new Avatar('1370a000', 0.5, true);
  avatar.wear(drawing);
  avatar.ride(new Mount(look));
  avatar.detail(far);
  avatar.batch(far, false);
  return avatar;
}

test('somebody who rides with others sits, leans and holds on as the nearest do, to a centimetre or so', () => {
  let leaned = 0;
  // One on four legs runs on the spot up there, thirty steps of it a second: it is right in the pictures that it is posed for.
  for (const [drawing, runs] of [[compileAvatar(samples[0]), false], [compileAvatar(bodySample(1)), true]]) for (const kind of [0, 2]) {
    const design = compileMount(mountSample(kind)), [near, far] = [rider(drawing, design), rider(drawing, design, 5.5)], input = drive();
    let worst = 0, posed = 0, frames = 0;
    for (let frame = 0; frame < 60 * 9; frame++) {
      ride(design, frame / 60, input);
      const was = far.riding?.version ?? 0;
      near.drive(input, 1 / 60, false);
      far.drive(input, 1 / 60, false);
      if (frame < 60) continue;
      frames++;
      posed += far.riding.version - was;
      assert.equal(far.rigged, false, 'it has no skeleton of its own');
      assert.ok(far.object.position.distanceTo(near.object.position) < 1e-6 && far.object.quaternion.angleTo(near.object.quaternion) < 1e-6);
      leaned = Math.max(leaned, UP.clone().applyQuaternion(near.object.quaternion).angleTo(UP));
      if (runs && far.riding.version === was) continue;
      const skin = near.object.children.find((child) => child.isSkinnedMesh), { boneMatrices } = (skin.skeleton.update(), skin.skeleton);
      for (const joint of ['head', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'chest']) {
        // Its own place in the mesh, as far out as a hand or a face is.
        const j = JOINT[joint], own = new THREE.Vector3().setFromMatrixPosition(skin.skeleton.boneInverses[j].clone().invert());
        const exact = own.clone().applyMatrix4(new THREE.Matrix4().fromArray(boneMatrices, j * 16));
        const { joints } = far.riding, at = j * 12;
        const kept = new THREE.Vector3(...[0, 4, 8].map((n) => joints[at + n] * own.x + joints[at + n + 1] * own.y + joints[at + n + 2] * own.z + joints[at + n + 3]));
        worst = Math.max(worst, kept.distanceTo(exact));
      }
    }
    console.log(drawing.body, kind ? 'on three wheels' : 'on two wheels', 'is off by', (worst * 100).toFixed(2), 'cm at most, posed in', posed, 'of', frames, 'frames');
    assert.ok(worst < 0.012, `${worst} m off`);
    assert.ok(posed < frames * 0.55, `posed in ${posed} of ${frames} frames`);
    near.dispose();
    far.dispose();
  }
  assert.ok(THREE.MathUtils.radToDeg(leaned) > 35, `leaned by ${THREE.MathUtils.radToDeg(leaned)} degrees`);
});

test('riders are on pages of their own, turned as they lean, with their hands where those of the nearest are', () => {
  const batches = new AvatarBatches(), street = new THREE.Group(), design = compileMount(mountSample(0)), eye = new THREE.Vector3();
  const scaled = compileAvatar({ body: 'humanoid', scale: [100, 90, 110], parts: samples[3] });
  const people = [compileAvatar(samples[0]), scaled].map((drawing) => rider(drawing, design, 8)), inputs = people.map(drive);
  const nearest = people.map((one) => rider(one.design, design));
  const walker = new Avatar('1370a000', 0.5, true);
  walker.wear(compileAvatar(samples[0]));
  walker.batch(8, false);
  for (let frame = 0; frame < 100; frame++) {
    people.forEach((one, i) => { ride(design, frame / 60 + i, inputs[i]); for (const each of [one, nearest[i]]) each.drive(inputs[i], 1 / 60, false); });
    walker.drive({ ...drive(), head: { position: new THREE.Vector3(0, 1.6, 0), rotation: new THREE.Quaternion() } }, 1 / 60, false);
    batches.draw([walker, ...people], eye, street);
  }
  assert.equal(street.children.length, 2, 'a page of those on foot and one of those who ride');
  const [onFoot, riding] = street.children;
  assert.equal(onFoot.geometry.instanceCount, 1);
  assert.ok(!onFoot.geometry.attributes.turn && onFoot.geometry.attributes.place.data.stride === 12, 'nothing is new for those on foot');
  assert.equal(riding.geometry.instanceCount, 2);
  const { turn, place } = riding.geometry.attributes;
  people.forEach((one, i) => {
    assert.ok(new THREE.Quaternion().fromBufferAttribute(turn, i).angleTo(one.object.quaternion) < 1e-3);
    assert.ok(new THREE.Vector3().fromBufferAttribute(place, i).distanceTo(one.object.position) < 1e-3);
    // The wrist, put where the shader has it.
    const wrist = new THREE.Vector3(0.698, 1.4, 0), row = one.riding.joints, at = JOINT.rightHand * 12;
    const drawn = new THREE.Vector3(...[0, 4, 8].map((n) => row[at + n] * wrist.x + row[at + n + 1] * wrist.y + row[at + n + 2] * wrist.z + row[at + n + 3]))
      .multiply(one.design.scale).applyQuaternion(one.object.quaternion).add(one.object.position);
    const skin = nearest[i].object.children.find((child) => child.isSkinnedMesh), { boneMatrices } = (skin.skeleton.update(), skin.skeleton);
    const exact = wrist.clone().applyMatrix4(new THREE.Matrix4().fromArray(boneMatrices, JOINT.rightHand * 16))
      .multiply(one.design.scale).applyQuaternion(one.object.quaternion).add(one.object.position);
    assert.ok(drawn.distanceTo(exact) < 0.015, `the hand is ${drawn.distanceTo(exact)} m from where it is near by`);
  });
  batches.draw([], eye, street);
  assert.equal(street.children.length, 0);
  batches.dispose();
  for (const one of [walker, ...people, ...nearest]) one.dispose();
});

/** Every corner that the mounts' draw has, where the shader puts it. */
function cornersOf(batches) {
  const { geometry, material } = batches.object, { chunk } = geometry.attributes, { meshes, joints } = batches.textures;
  const size = meshes.image.width, planes = 3, layer = size * meshes.image.height * 4, out = [];
  assert.ok(material);
  for (let i = 0; i < geometry.instanceCount; i++) for (let v = 0; v < size; v++) {
    const at = chunk.getX(i) * layer + chunk.getY(i) * planes * size * 4 + v * 4, [x, y, z, joint] = [0, 1, 2, 3].map((n) => half(meshes.image.data[at + n]));
    const row = (chunk.getZ(i) * joints.image.width + joint * 3) * 4, m = joints.image.data;
    out.push(new THREE.Vector3(...[0, 4, 8].map((n) => m[row + n] * x + m[row + n + 1] * y + m[row + n + 2] * z + m[row + n + 3])));
  }
  return out;
}

/** Where the corners of a mount are by its own skinned mesh. */
function skinned(mount, geometry = mount.design.geometry) {
  const { index, attributes: { position, skinIndex } } = geometry, bones = mount.matrices();
  return Array.from(index.array, (v) => new THREE.Vector3().fromBufferAttribute(position, v)
    .applyMatrix4(new THREE.Matrix4().fromArray(bones, skinIndex.getX(v) * 16)).applyMatrix4(mount.object.matrixWorld));
}

test('32 different mounts are one draw, and every corner of each is where its own mesh has it', () => {
  const batches = new MountBatches(), eye = new THREE.Vector3(), hidden = [];
  // Some of them are so far off that they would have a simpler mesh.
  batches.far = Infinity;
  const mounts = Array.from({ length: 32 }, (_, i) => {
    const mount = new Mount(compileMount(mountSample(i)));
    mount.rear = i % 5 === 2 ? 0.5 : 0;
    for (let n = 0; n < 40; n++) mount.advance(1 / 60, 14, (i % 3) * 4, 2, new THREE.Vector3(3, 0, -14));
    mount.place(new THREE.Vector3((i % 8) * 3, 0, -8 - i), i, 1);
    return mount;
  });
  batches.draw(mounts, eye, everything, 5, (mount) => hidden.push(mount));
  assert.deepEqual(hidden, mounts);
  assert.equal(new Set(mounts.map(({ design }) => design.code)).size, 32);
  assert.equal(batches.counts.mounts, 32);
  const { geometry } = batches.object;
  assert.equal(geometry.instanceCount, mounts.reduce((sum, { design }) => sum + Math.ceil(design.geometry.index.count / 384), 0), 'no more than they have');
  assert.equal(batches.textures.meshes.image.depth, 32);
  assert.deepEqual([...batches.textures.meshes.layerUpdates].sort((a, b) => a - b), Array.from({ length: 32 }, (_, i) => i), 'all of them are uploaded after it has grown');
  const drawn = cornersOf(batches);
  let at = 0;
  // The nearest first, so that nothing behind them is lit in vain.
  for (const mount of mounts.toSorted((a, b) => a.object.position.length() - b.object.position.length())) {
    const own = skinned(mount);
    own.forEach((corner, i) => assert.ok(corner.distanceTo(drawn[at + i]) < 0.003, `${corner.distanceTo(drawn[at + i])} m off`));
    at += Math.ceil(own.length / 384) * 384;
  }
  // One who comes back or goes on needs nothing new, and what nobody rides any more makes room.
  batches.textures.meshes.clearLayerUpdates();
  batches.draw(mounts, eye, everything, 5, () => {});
  assert.equal(batches.textures.meshes.layerUpdates.size, 0);
  batches.dispose();
});

test('a mount goes over to the draw of all and to a simpler mesh with room at each edge, and out of the picture it costs nothing', () => {
  const batches = new MountBatches(), eye = new THREE.Vector3(), design = compileMount(mountSample(0)), mount = new Mount(design);
  const at = (distance, frustum = everything, near = 5) => {
    let hidden = false;
    mount.place(new THREE.Vector3(0, 0, -distance), 0, 1);
    batches.draw([mount], eye, frustum, near, () => { hidden = true; });
    return [hidden, batches.object.visible ? batches.object.geometry.instanceCount : 0];
  };
  const whole = Math.ceil(design.geometry.index.count / 384);
  assert.deepEqual(at(40), [true, whole], 'it is whole until there is a simpler one');
  simple(design.geometry, SIMPLE, true);
  for (const [distance, expected] of [
    [4, [false, 0]], [4.9, [false, 0]], [5.1, [true, whole]], [4.7, [true, whole]], [4.4, [false, 0]], [4.7, [false, 0]],
    [21, [true, whole]], [23, [true, 5]], [21, [true, 5]], [19, [true, whole]], [300, [true, 5]],
  ]) assert.deepEqual(at(distance), expected, `${distance} m off`);
  const far = cornersOf((at(40), batches));
  skinned(mount, simple(design.geometry, SIMPLE, true)).forEach((corner, i) => assert.ok(corner.distanceTo(far[i]) < 0.003));
  assert.deepEqual(at(40, { intersectsSphere: () => false }), [true, 0], 'out of the picture');
  assert.deepEqual(at(3, everything, 2), [true, whole], 'where many are close together');
  mount.place(new THREE.Vector3(0, 0, -50), 0, 1);
  batches.draw([mount], eye, everything, 5, () => {}, 51);
  assert.equal(batches.counts.mounts, 1, 'some of it is still seen');
  batches.draw([mount], eye, everything, 5, () => {}, 49);
  assert.equal(batches.counts.mounts, 0, 'it is farther off than anybody is seen');
  // One that is too large for its place goes on being drawn by itself.
  const huge = { ...design, code: 'huge', geometry: new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 4000), 3)) };
  const other = new Mount(huge);
  other.place(new THREE.Vector3(0, 0, -10), 0, 1);
  batches.draw([other], eye, everything, 5, () => assert.fail('nobody would see it'));
  batches.dispose();
});

test('people who ride the same have one simpler mesh made, and it is made again when what they ride is painted', () => {
  const batches = new MountBatches(), eye = new THREE.Vector3(), mounts = Array.from({ length: 3 }, () => new Mount(compileMount(mountSample(4)))), { geometry } = mounts[0];
  mounts.forEach((mount, i) => mount.place(new THREE.Vector3(i * 3, 0, -40), 0, 1));
  const draw = () => { batches.draw(mounts, eye, everything, 5, () => {}); return [batches.counts.far, batches.textures.meshes.layerUpdates.size]; };
  const written = () => { batches.textures.meshes.clearLayerUpdates(); return draw(); };
  const dyes = () => Array.from({ length: 3 * 384 }, (_, i) => half(batches.textures.meshes.image.data[batches.object.geometry.attributes.chunk.getX(0) * 384 * 24 * 12 + (batches.object.geometry.attributes.chunk.getY(0) * 3 + 2) * 384 * 4 + i]));
  assert.deepEqual(written(), [0, 1]);
  reduceFor(1000);
  assert.ok(reduced(geometry, SIMPLE, true) && mounts.slice(1).every((one) => one.geometry === geometry || !reduced(one.geometry, SIMPLE, true)), 'only that of the first has been asked for');
  assert.deepEqual(written(), [3, 1]);
  assert.deepEqual(written(), [3, 0], 'it is there once and for all');
  const { dye } = geometry.attributes;
  for (const { geometry: { attributes } } of mounts) {
    attributes.dye.array.fill(0.25);
    attributes.dye.needsUpdate = true;
  }
  assert.deepEqual(written(), [0, 1], 'it has its new dyes at once, and is whole again');
  assert.ok(dye.version && dyes().every((n, i) => i % 4 === 3 || n === 0.25));
  reduceFor(1000);
  assert.deepEqual(written(), [3, 1]);
  assert.ok(dyes().every((n, i) => i % 4 === 3 || n === 0.25));
  batches.dispose();
});

test('where a dye is a place in a picture, the picture stays where it was as corners go, and at its edges too', () => {
  // A tube in two halves, each with a picture of its own that goes round and along it, and a joint in the middle.
  const around = 32, along = 24, place = [], normal = [], dye = [], skin = [], index = [];
  const at = (u, v) => [Math.cos(u * Math.PI * 2) * 0.2, v - 0.5, Math.sin(u * Math.PI * 2) * 0.2];
  for (const part of [0, 1]) for (let y = 0; y <= along; y++) for (let x = 0; x <= around / 2; x++) {
    const u = (part + x / (around / 2)) / 2, v = y / along, [px, py, pz] = at(u, v);
    place.push(px, py, pz);
    normal.push(px / 0.2, 0, pz / 0.2);
    // The second one is turned, elsewhere, and on another layer.
    dye.push(...(part ? [0.9 - v * 0.4, x / (around / 2) * 0.5, 7] : [x / (around / 2), v, 2]));
    skin.push(0, 0, 0, 0);
    if (x < around / 2 && y < along) {
      const i = place.length / 3 - 1, up = i + around / 2 + 1;
      index.push(i, up, i + 1, i + 1, up, up + 1);
    }
  }
  const geometry = new THREE.BufferGeometry().setIndex(index), set = (name, of, size) => geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(of), size));
  set('position', place, 3);
  set('normal', normal, 3);
  set('dye', dye, 3);
  set('surface', Array.from({ length: place.length / 3 * 2 }, (_, i) => (i % 2 ? 1 : 3)), 2);
  set('skinIndex', skin, 4);
  const less = simple(geometry, 300), { position, dye: is } = less.attributes;
  assert.ok(less.index.count <= 900 && less.index.count > 800);
  let worst = 0;
  for (let i = 0; i < position.count; i += 3) {
    const layer = is.getZ(i);
    assert.ok([1, 2].every((n) => is.getZ(i + n) === layer) && (layer === 2 || layer === 7), 'a face is on one layer');
    // In the middle of each face, and at its corners.
    for (const [a, b, c] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3]]) {
      const mean = (from, n) => from.getComponent(i, n) * a + from.getComponent(i + 1, n) * b + from.getComponent(i + 2, n) * c;
      const [s, t] = [mean(is, 0), mean(is, 1)], [u, v] = layer === 2 ? [s / 2, t] : [(1 + t * 2) / 2, (0.9 - s) / 0.4], [x, y, z] = at(u, v);
      worst = Math.max(worst, Math.hypot(x - mean(position, 0), y - mean(position, 1), z - mean(position, 2)));
    }
  }
  assert.ok(worst < 0.03, `the picture has moved by ${worst} m`);
});

function simple(geometry, triangles, thin) {
  while (!reduced(geometry, triangles, thin)) reduceFor(10);
  return reduced(geometry, triangles, thin);
}

test('a bar 24 mm thick is still as thick in the simpler mesh of a mount, beside a large body that has most of the triangles', () => {
  const pieces = [new THREE.SphereGeometry(0.6, 48, 24), ...[-0.8, 0.8].map((x) => new THREE.CylinderGeometry(0.012, 0.012, 1.6, 8, 12).translate(x, 0, 0))], all = { position: [], normal: [], dye: [], surface: [], skinIndex: [] }, index = [];
  for (const piece of pieces) {
    const { position, normal } = piece.attributes, first = all.position.length / 3;
    index.push(...Array.from(piece.index.array, (i) => i + first));
    all.position.push(...position.array);
    all.normal.push(...normal.array);
    for (let i = 0; i < position.count; i++) { all.dye.push(0.5, 0.5, 0.5); all.surface.push(0, 1); all.skinIndex.push(0, 0, 0, 0); }
  }
  // How much is left of the surface of the bars.
  const left = (thin) => {
    const geometry = new THREE.BufferGeometry().setIndex(index);
    for (const [name, values] of Object.entries(all)) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), { surface: 2, skinIndex: 4 }[name] ?? 3));
    const { index: at, attributes: { position } } = simple(geometry, 200, thin), [a, b, c] = [0, 0, 0].map(() => new THREE.Vector3());
    let area = 0;
    for (let i = 0; i < at.count; i += 3) {
      [a, b, c].forEach((corner, k) => corner.fromBufferAttribute(position, at.getX(i + k)));
      if (Math.abs(a.x) > 0.7) area += new THREE.Triangle(a, b, c).getArea();
    }
    assert.ok(at.count <= 600);
    return area / (2 * 2 * Math.PI * 0.012 * 1.6);
  };
  const [thin, not] = [left(true), left()];
  assert.ok(thin > 0.6, `${thin}`);
  assert.ok(not < 0.4, `${not}: an avatar is simplified as it always was`);
});

test('a small lamp is still there in the simpler mesh of a mount, where a box of the same size that does not glow is not', () => {
  // A round body, and beside it two boxes as large as the tail lamp of a motorbike.
  const left = [1, 0].map((glows) => {
    const pieces = [new THREE.SphereGeometry(0.6, 48, 24), ...[-0.8, 0.8].map((x) => new THREE.BoxGeometry(0.18, 0.04, 0.02).translate(x, 0, 0))], index = [], all = { position: [], normal: [], dye: [], surface: [], skinIndex: [] };
    pieces.forEach((piece, n) => {
      const { position, normal } = piece.attributes, first = all.position.length / 3;
      index.push(...Array.from(piece.index.array, (i) => i + first));
      all.position.push(...position.array);
      all.normal.push(...normal.array);
      for (let i = 0; i < position.count; i++) { all.dye.push(0.5, 0.5, 0.5); all.surface.push(n && glows, 1); all.skinIndex.push(0, 0, 0, 0); }
    });
    const geometry = new THREE.BufferGeometry().setIndex(index);
    for (const [name, values] of Object.entries(all)) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), { surface: 2, skinIndex: 4 }[name] ?? 3));
    const { index: at, attributes: { position } } = simple(geometry, 300, true), [a, b, c] = [0, 0, 0].map(() => new THREE.Vector3());
    let area = 0;
    for (let i = 0; i < at.count; i += 3) {
      [a, b, c].forEach((corner, k) => corner.fromBufferAttribute(position, at.getX(i + k)));
      if (Math.abs(a.x) > 0.65) area += new THREE.Triangle(a, b, c).getArea();
    }
    return area / (2 * 2 * (0.18 * 0.04 + 0.18 * 0.02 + 0.04 * 0.02));
  });
  assert.ok(left[0] > 0.6, `${left}`);
  assert.ok(left[1] < left[0] / 2, `${left}`);
});

test('a simpler mesh has at most as many triangles as asked for, its joints and its dyes, and about its size', () => {
  const box = (geometry) => new THREE.Box3().setFromBufferAttribute(geometry.attributes.position).getSize(new THREE.Vector3());
  for (const geometry of [stressDesign(0, 5000).geometry, compileMount(mountSample(2)).geometry, compileAvatar([['head', '#123456', 'oval', 0, 0, 0, 200, 200, 200, 32, 16]]).geometry]) {
    assert.equal(reduced(geometry, 500), undefined, 'it is worked out over some pictures');
    const less = simple(geometry, 500), dyes = ({ attributes: { dye, skinIndex } }) => new Set(Array.from({ length: dye.count }, (_, i) => [dye.getX(i), dye.getY(i), dye.getZ(i), skinIndex.getX(i)].map((n) => n.toFixed(3)).join()));
    assert.ok(less.index.count <= 1500 && less.index.count > 1300, `${less.index.count / 3} triangles`);
    const had = dyes(geometry);
    for (const one of dyes(less)) assert.ok(had.has(one));
    for (const { array } of Object.values(less.attributes)) assert.ok(array.every(Number.isFinite));
    const [was, is] = [box(geometry), box(less)];
    for (const axis of ['x', 'y', 'z']) assert.ok(is[axis] <= was[axis] * 1.01 && is[axis] > was[axis] * 0.65, `${axis}: ${is[axis]} of ${was[axis]} m`);
    const n = new THREE.Vector3();
    for (let i = 0; i < less.attributes.normal.count; i++) assert.ok(Math.abs(n.fromBufferAttribute(less.attributes.normal, i).length() - 1) < 0.01);
  }
});

/** The street with `count` riders, each `away(i)` metres ahead, as the page has it but for the network and the renderer. */
async function street(t, count, { rides = true, network = { on() {} } } = {}) {
  const { ClientCrowd } = await import('../systems/ClientCrowd.ts');
  const { ClientEntities } = await import('../systems/ClientEntities.ts');
  const { ClientStage } = await import('../systems/ClientStage.ts');
  const view = new THREE.PerspectiveCamera(70, 1, 0.05, 1000);
  view.position.y = 1.6;
  const world = { frame: 0, graphics: { view }, network };
  world.entities = new ClientEntities(world);
  world.entities.player = {};
  world.stage = new ClientStage(world);
  world.crowd = new ClientCrowd(world);
  world.crowd.init();
  world.crowd.start();
  t.after(() => world.crowd.destroy());
  const people = Array.from({ length: count }, (_, i) => {
    const id = `abc${i}`;
    world.entities.peerJoined(id, 'abcd');
    t.after(() => world.entities.peerLeft(id));
    const remote = world.entities.people.get(id);
    remote.avatar.wear(compileAvatar(samples[i % samples.length]));
    if (rides) {
      remote.avatar.ride(new Mount(compileMount(mountSample(i))));
      world.stage.add(remote.avatar.mount.object);
    }
    return remote;
  });
  let clock = 0;
  world.go = (away, { yaw = 0, hand = false, frames = 1, speed = 0 } = {}) => {
    for (let f = 0; f < frames; f++) {
      world.frame++;
      clock += 1 / 60;
      view.rotation.y = yaw;
      view.updateMatrixWorld();
      people.forEach((remote, i) => {
        const pose = new Float32Array(29), [height] = rides ? rearedEye(remote.avatar.mount.design, 0) : [1.6];
        pose[0] = pose[6] = (i % 5) * 0.4 + speed * clock;
        pose[2] = pose[8] = -away(i);
        pose[3] = speed;
        pose[7] = height;
        pose[12] = 1;
        if (hand) pose.set([1, pose[0] + 0.3, 1.9, pose[2], 0, 0, 0, 1], 21);
        world.entities.peerPose(remote.id, pose, -world.frame, 100);
        world.time = performance.now() / 1000;
        remote.lateUpdate(1 / 60);
      });
      world.stage.gather(null);
      world.during?.();
      world.crowd.postTick();
    }
  };
  return { world, people };
}

test('riders are drawn together beyond five metres, never as a picture, and the nearest eight at most by themselves', async (t) => {
  const { world, people } = await street(t, 12);
  const { crowd } = world, drawn = () => ({ ...crowd.counts, mounts: crowd.mounts.counts.mounts });
  world.go(() => 10);
  assert.deepEqual(drawn(), { live: 0, baked: 12, sprites: 0, mounts: 12 });
  world.go(() => 200);
  assert.deepEqual(drawn(), { live: 0, baked: 12, sprites: 0, mounts: 12 });
  assert.ok(people.every(({ avatar }) => !avatar.sprite && avatar.simpler && avatar.rate === 1 / 5));
  world.go((i) => (i < 3 ? 3 : 10));
  assert.deepEqual(drawn(), { live: 3, baked: 9, sprites: 0, mounts: 9 });
  world.during = () => {
    people.forEach(({ avatar }, i) => assert.equal(avatar.mount.object.visible, i < 3, 'one is drawn once'));
  };
  world.go((i) => (i < 3 ? 3 : 10));
  world.during = undefined;
  assert.ok(people.every(({ avatar }) => avatar.mount.object.visible), 'they are hidden for the picture alone');
  world.go((i) => 3 + i * 0.1, { frames: 3 });
  assert.equal(drawn().live, 8);
  // A mount that has been in the draw of all stays there until it is well inside the edge.
  assert.ok(drawn().mounts >= 4 && drawn().mounts < 12);
  const byDistance = people.map(({ avatar }) => avatar).sort((a, b) => a.distance - b.distance);
  assert.deepEqual(byDistance.map(({ rigged }) => rigged), byDistance.map((_, i) => i < 8), 'the nearest');
  // Whoever gets off is a picture again so far away, and is worked out as anybody on foot.
  world.go(() => 30);
  world.stage.remove(people[0].avatar.mount.object);
  people[0].avatar.ride();
  const pose = new Float32Array(29);
  pose[2] = pose[8] = -30;
  pose[7] = 1.6;
  pose[12] = 1;
  world.entities.peerPose(people[0].id, pose, -9999, 100);
  people[0].lateUpdate(1 / 60);
  assert.ok(people[0].avatar.sprite && !people[0].avatar.riding && people[0].avatar.rate === 0);
});

test('tracked hands and gestures move a rider who is drawn with others, and one who sits still is left alone', async (t) => {
  const { world, people: [{ avatar }] } = await street(t, 1);
  world.go(() => 8, { frames: 240 });
  const { version } = avatar.riding, still = avatar.riding.joints.slice(), hand = JOINT.rightHand * 12;
  world.go(() => 8, { frames: 60 });
  assert.equal(avatar.riding.version, version);
  world.go(() => 8, { frames: 30, hand: true });
  assert.ok(!avatar.rigged && avatar.riding.version > version + 10);
  const wrist = (joints) => new THREE.Vector3(...[0, 4, 8].map((n) => joints[hand + n] * 0.698 + joints[hand + n + 1] * 1.4 + joints[hand + n + 3]));
  assert.ok(wrist(avatar.riding.joints).y - wrist(still).y > 0.4, 'the hand is up');
  world.go(() => 8, { frames: 10 });
  assert.ok(wrist(avatar.riding.joints).distanceTo(wrist(still)) < 0.02, 'and back on the bars');
  const before = avatar.riding.version;
  avatar.play(animations.wave, 0.5);
  world.go(() => 8, { frames: 20 });
  assert.ok(avatar.gesturing && avatar.riding.version > before + 5);
  world.go(() => 8, { frames: 60 });
  assert.equal(avatar.gesturing, false);
});

test('out of the picture a mount goes on, five times a second and without its rider, and nothing jumps as it comes back', async (t) => {
  const { world, people: [{ avatar }] } = await street(t, 1);
  let hung = 0;
  const { mount } = avatar, advance = mount.advance.bind(mount);
  mount.advance = (...args) => { hung++; advance(...args); };
  world.go(() => 10, { frames: 120, speed: 0 });
  assert.equal(hung, 120, 'near by in every picture');
  hung = 0;
  const { version } = avatar.riding;
  world.go(() => 10, { frames: 120, yaw: Math.PI });
  assert.ok(hung >= 9 && hung <= 11, `${hung} times in two seconds`);
  assert.equal(avatar.riding.version, version);
  assert.equal(world.crowd.mounts.counts.mounts, 0);
  hung = 0;
  world.go(() => 50, { frames: 120 });
  assert.ok(hung > 25 && hung < 45, `${hung} times in two seconds, 50 m off`);
  // Nor is anybody posed or drawn who is farther off than people are seen.
  const last = avatar.riding.version;
  world.crowd.end = 40;
  hung = 0;
  world.go(() => 50, { frames: 120, hand: true });
  assert.ok(hung >= 9 && hung <= 11 && !avatar.inView, `${hung} times in two seconds, too far off`);
  assert.deepEqual([avatar.riding.version, world.crowd.mounts.counts.mounts, world.crowd.counts.baked], [last, 0, 0]);
});

test('people and what they ride go bit by bit before the distance that is chosen, and nobody is drawn beyond it but inside a block', async (t) => {
  const riding = await street(t, 2), { crowd } = riding.world;
  const drawn = () => [crowd.counts.baked, crowd.counts.sprites, crowd.mounts.counts.mounts];
  /** How much is gone of what is drawn first, by what its instance says. */
  const less = (mesh, name, n = 0) => mesh.geometry.attributes[name].getComponent(0, n) % 1;
  const meshOf = (world, name) => { let found; world.stage.scene.traverse((one) => { if (one.name === name && !world.stage.spares.children.includes(one)) found = one; }); return found; };
  riding.world.go(() => 900);
  assert.deepEqual(drawn(), [2, 0, 2], 'as far as a node tells of anybody, before one chooses');
  riding.world.go(() => 1001);
  assert.deepEqual(drawn(), [0, 0, 0]);
  crowd.see(100);
  let whole, half;
  riding.world.during = () => { whole ??= [less(meshOf(riding.world, 'mounts'), 'chunk'), less(meshOf(riding.world, 'avatar bodies'), 'place', 3)]; };
  riding.world.go(() => 88);
  assert.deepEqual(drawn(), [2, 0, 2]);
  assert.deepEqual(whole, [0, 0], 'all of them is there');
  riding.world.during = () => { half ??= [less(meshOf(riding.world, 'mounts'), 'chunk'), less(meshOf(riding.world, 'avatar bodies'), 'place', 3)]; };
  riding.world.go(() => 95);
  assert.ok(half.every((much) => Math.abs(much - 0.5) < 0.01), `${half} of them is gone`);
  riding.world.during = undefined;
  riding.world.go(() => 101);
  assert.deepEqual(drawn(), [0, 0, 0]);

  const walking = await street(t, 2, { rides: false }), on = () => walking.world.crowd.counts.sprites;
  walking.world.crowd.see(100);
  let sprite;
  walking.world.during = () => { sprite = less(meshOf(walking.world, 'avatar sprites'), 'slot'); };
  walking.world.go(() => 95);
  assert.equal(on(), 2);
  assert.ok(Math.abs(sprite - 0.5) < 0.01, `${sprite} of them is gone`);
  walking.world.during = undefined;
  walking.world.go(() => 101);
  assert.equal(on(), 0);
  const [{ avatar }] = walking.people;
  avatar.where = 'inside';
  walking.world.go(() => 101);
  assert.ok(avatar.inView && avatar.gone === 0, 'an inside is as large as it is');
  avatar.where = 'street';
});

test('a node is asked for people out to the distance that is chosen, once it rests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const heard = {}, asked = [], { world: { crowd } } = await street(t, 0, { network: { on: (name, hears) => { heard[name] = hears; }, watchCrowd: (metres) => asked.push(metres) } });
  crowd.see(300);
  t.mock.timers.tick(1000);
  assert.deepEqual(asked, [], 'there is nobody to ask yet');
  heard.ready();
  assert.deepEqual(asked, [300]);
  for (const metres of [310, 400, 520.4]) { crowd.see(metres); t.mock.timers.tick(100); }
  assert.deepEqual([crowd.end, asked], [520, [300]], 'it is drawn at once');
  t.mock.timers.tick(400);
  assert.deepEqual(asked, [300, 520]);
  crowd.see(700);
  crowd.see(520);
  t.mock.timers.tick(400);
  assert.deepEqual(asked, [300, 520], 'nor for the same again');
  assert.deepEqual([5, 5000, NaN, null].map((metres) => (crowd.see(metres), crowd.end)), [50, 1000, 1000, 1000]);
});

test('the marks of 32 riders last, and those of one or two are as close together as ever', () => {
  const design = compileMount(mountSample(0));
  const marks = (riders, sliding, seconds) => {
    const effects = new MountEffects(), mounts = Array.from({ length: riders }, () => new Mount(design)), eye = new THREE.Vector3(0, 2, 0);
    for (let f = 0; f < seconds * 60; f++) {
      mounts.forEach((mount, i) => {
        const angle = i + (f / 60) * (15 / (10 + i));
        Object.assign(mount, { forward: 15, still: 0, slip: i < sliding ? 1 : 0, slide: i < sliding ? 0.6 : 0 });
        mount.place(new THREE.Vector3(Math.cos(angle) * (10 + i), 0, Math.sin(angle) * (10 + i)), Math.PI - angle, 1);
      });
      effects.update(mounts, eye, 1 / 60);
    }
    const [strips] = effects.object.children, { array } = strips.geometry.attributes.strip0.data, made = [];
    for (let at = 0; at < array.length; at += 16) if (array[at + 14] === 9) made.push([array[at + 3], Math.hypot(array[at + 4] - array[at], array[at + 6] - array[at + 2])]);
    return { oldest: seconds - Math.min(...made.map(([since]) => since)), length: made.reduce((sum, [, long]) => sum + long, 0) / made.length };
  };
  const [one, many] = [marks(1, 1, 2), marks(32, 4, 8)];
  assert.ok(one.length > 0.26 && one.length < 0.51, `${one.length} m each`);
  assert.ok(many.oldest > 7.5, `the oldest mark of 32 riders, 4 of them sliding, is ${many.oldest} s old after 8`);
});
