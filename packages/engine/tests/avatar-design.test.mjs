// Run with node --test packages/engine/tests/avatar-design.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { compileAvatar, unpackAvatar } = await import('../extras/avatar/AvatarDesign.ts');
const { avatarBuilder, starterAvatar } = await import('../extras/avatar/AvatarKit.ts');
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { deviceDraft, newSecret, readStatement, sign } = await import('../extras/nostr/nostr.ts');

const part = (shape, ...numbers) => ['head', '#123abc', shape, ...numbers];
const box = part('box', -5, 5, 0, 300, 250, 150);
const gem = part('gem', 0, 100, 0, 50, 100, 200);
const triangle = part('triangle', 0, 0, -50, 0, 55, 0, 50, 0, 0);
const oval = part('oval', 0, 100, 0, 300, 350, 310, 32, 16);
const spike = part('tube', 0, 50, 0, -90, 180, 45, 60, 0, 5);

test('the starter and every shape round-trip to one identical skinned mesh', () => {
  for (const parts of [JSON.parse(starterAvatar), [box, gem, triangle, spike, oval]]) {
    const local = compileAvatar(parts);
    const remote = unpackAvatar(local.code);
    assert.equal(remote.triangles, local.triangles);
    assert.ok(local.triangles <= 5000);
    for (const [name, attribute] of Object.entries(local.geometry.attributes)) {
      assert.deepEqual(remote.geometry.attributes[name].array, attribute.array);
      assert.ok(attribute.array.every(Number.isFinite));
    }
    assert.deepEqual(remote.geometry.index.array, local.geometry.index.array);
    assert.equal(remote.geometry.groups.length, 0);
  }
});

test('the optional builder reports the compiler costs and writes only on request', t => {
  const dir = mkdtempSync(join(tmpdir(), 'avatar-kit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'build.mjs'), json = join(dir, 'avatar.json');
  const run = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
  writeFileSync(script, avatarBuilder);
  writeFileSync(json, starterAvatar);
  const report = run();
  assert.equal(readFileSync(json, 'utf8'), starterAvatar);
  assert.equal(run('--write'), report);
  const built = readFileSync(json, 'utf8');
  const { parts } = JSON.parse(built);
  const design = compileAvatar(JSON.parse(built));
  assert.equal(report.trim(), design.triangles + ' custom triangles, ' + design.bytes + ' packed bytes');
  assert.equal(unpackAvatar(design.code).code, design.code);
  assert.ok(parts.some(p => p[2] === 'triangle'));
  const left = parts.find(p => p[0] === 'leftUpperArm');
  const right = parts.find(p => p[0] === 'rightUpperArm');
  assert.equal(left[3], -right[3]);
  assert.equal(left[6], -right[6]);

  for (const extra of [
    "Array(50).fill(['head', '#ffffaa', 'triangle', 0,0,0, 0,10,0, 10,0,0])",
    "Array(40).fill(['head', '#ffffaa', 'tube', 0,0,0, 0,10,0, 5,5,32])",
  ]) {
    writeFileSync(script, avatarBuilder.replace('const parts = [];', 'const parts = ' + extra + ';'));
    assert.throws(() => run('--write'), /Over budget/);
    assert.equal(readFileSync(json, 'utf8'), built);
  }
});

test('5000 triangles pass, 5001 fail, locally and in an incoming drawing', () => {
  const full = [...Array(5).fill(oval), [...oval.slice(0, -2), 10, 11]];
  const design = compileAvatar(full);
  assert.equal(design.geometry.index.count, 15000);
  assert.equal(design.bytes, 79);
  assert.equal(unpackAvatar(design.code).triangles, 5000);
  assert.throws(() => compileAvatar([...full, triangle]), /5001/);
  const extra = atob(compileAvatar([triangle]).code).slice(1);
  assert.equal(unpackAvatar(btoa(atob(design.code) + extra)), undefined);
});

test('ovals have closed ends, outward normals and bounded resolution', () => {
  for (const [sides, bands] of [[3, 2], [9, 5], [32, 16]]) {
    const { geometry, triangles } = compileAvatar([[...oval.slice(0, -2), sides, bands]]);
    assert.equal(triangles, 2 * sides * (bands - 1));
    const { position, normal } = geometry.attributes;
    const face = new THREE.Triangle(), n = new THREE.Vector3();
    const edges = new Map();
    for (let i = 0; i < geometry.index.count; i += 3) {
      const indices = [0, 1, 2].map(j => geometry.index.getX(i + j));
      face.a.fromBufferAttribute(position, indices[0]);
      face.b.fromBufferAttribute(position, indices[1]);
      face.c.fromBufferAttribute(position, indices[2]);
      assert.ok(face.getArea() > 0);
      const direction = face.getNormal(new THREE.Vector3());
      for (const [j, index] of indices.entries()) {
        assert.ok(n.fromBufferAttribute(normal, index).dot(direction) > 0);
        const other = indices[(j + 1) % 3];
        const edge = Math.min(index, other) + ':' + Math.max(index, other);
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    assert.ok([...edges.values()].every(count => count === 2));
    geometry.dispose();
  }
  for (const counts of [[2, 2], [3, 1], [33, 2], [3, 17], [4, 2.1]]) {
    assert.throws(() => compileAvatar([[...oval.slice(0, -2), ...counts]]), /sides|bands/);
  }
  const tube = [...spike.slice(0, -2), 25, 32];
  const design = compileAvatar([tube]);
  assert.equal(unpackAvatar(design.code).triangles, 124);
  assert.throws(() => compileAvatar([[...tube.slice(0, -1), 33]]), /sides/);
});

test('a maximum drawing fits About with a signed name and never authenticates a name on its own', () => {
  const code = compileAvatar([...Array(54).fill(triangle), ...Array(13).fill(box)]).code;
  assert.equal(atob(code).length, 900);
  assert.throws(() => compileAvatar(Array(65).fill(triangle)), /packed bytes/);
  const identity = 'cd'.repeat(32);
  const name = '\\'.repeat(24);
  const event = sign(newSecret(), deviceDraft(identity, name));
  const bytes = value => new TextEncoder().encode(JSON.stringify(value));
  const statement = bytes({ ...event, avatar: code });
  assert.ok(statement.length <= 2048);
  assert.equal(readStatement(statement, identity).name, name);
  assert.equal(readStatement(bytes({ avatar: code }), identity), undefined);
  assert.equal(readStatement(statement, 'ab'.repeat(32)), undefined);
});

test('invalid, oversized, truncated or unknown drawings cannot produce geometry', () => {
  const packed = atob(compileAvatar([box]).code);
  for (const value of [null, {}, '!', 'A'.repeat(1204), btoa(packed.slice(0, -1)), btoa('\x02' + packed.slice(1)),
    btoa('\x01\xff' + packed.slice(2)), btoa('\x01\x04\xff' + packed.slice(3))]) assert.equal(unpackAvatar(value), undefined);
  for (const bad of [[], {}, [null], [['missing', ...box.slice(1)]], [part('script')], [part('box', 1, 0, 0, 10, 10, 10)],
    [part('tube', 0, 0, 0, 0, 0, 0, 5, 5, 4)], [part('tube', 0, 0, 0, 0, 20, 0, 10, 0, 100000)],
    [part('triangle', 0, 0, 0, 10, 0, 0, 20, 0, 0)], [part('box', 0, 625, 0, 100, 400, 100)]]) {
    assert.throws(() => compileAvatar(bad));
  }
});

test('two people share a material and keep their rigs through swaps, distance and scene changes', () => {
  const [a, b] = [1, 2].map(seed => new Avatar('1234abcd', seed));
  const hip = a.object.getObjectByName('hips');
  const ghost = a.ghost;
  const skin = avatar => avatar.object.children.find(mesh => mesh.isSkinnedMesh);
  const before = hip.rotation.z = 0.25;
  a.wear(compileAvatar([box]));
  b.wear(compileAvatar([gem]));
  assert.equal(skin(a).material, skin(b).material);
  assert.equal(skin(a).skeleton.bones[0], hip);
  assert.equal(hip.rotation.z, before);
  assert.equal(a.ghost, null);
  assert.equal(ghost.points.visible, false);
  assert.equal(a.aura.visible, false);
  for (const [distance, far] of [[20, false], [23, true], [20, true], [17, false]]) {
    a.detail(distance);
    assert.equal(a.sprite, far);
    assert.equal(skin(a).visible, !far);
  }
  a.hang(new THREE.Group(), 'inside');
  assert.notEqual(skin(a).material, skin(b).material);
  a.wear();
  assert.equal(a.ghost, ghost);
  assert.equal(ghost.points.visible, true);
  assert.equal(skin(a), undefined);
  a.dispose();
  b.dispose();
});

test('remote drawings skip offscreen poses and resume on the first visible frame', async t => {
  const { ClientCrowd } = await import('../systems/ClientCrowd.ts');
  const { ClientEntities } = await import('../systems/ClientEntities.ts');
  const { ClientStage } = await import('../systems/ClientStage.ts');
  const view = new THREE.PerspectiveCamera(70, 1, 0.05, 100);
  view.position.y = 1.6;
  const world = { frame: 0, graphics: { view }, network: { on() {} } };
  world.entities = new ClientEntities(world);
  world.entities.player = {};
  world.stage = new ClientStage(world);
  world.crowd = new ClientCrowd(world);
  world.crowd.init();
  world.crowd.start();
  t.after(() => world.crowd.destroy());
  const id = 'abcde';
  world.entities.peerJoined(id, 'abcd');
  t.after(() => world.entities.peerLeft(id));
  const remote = world.entities.people.get(id);
  const avatar = remote.avatar;
  avatar.wear(compileAvatar([box]));
  let solves = 0;
  const drive = avatar.drive.bind(avatar);
  avatar.drive = (...args) => { solves++; drive(...args); };
  const frame = (z, yaw, expected) => {
    // A reset of the sender's clock gives us the new pose immediately.
    const pose = new Float32Array(29);
    pose[2] = pose[8] = z;
    pose[7] = 1.6;
    pose[12] = 1;
    world.entities.peerPose(id, pose, -(++world.frame), 100);
    world.time = performance.now() / 1000;
    view.rotation.y = yaw;
    view.updateMatrixWorld();
    remote.lateUpdate(0.1);
    assert.equal(avatar.object.position.z, z);
    assert.equal(remote.drawn().position.z, z);
    if (avatar.design && !avatar.sprite) {
      world.stage.gather(null);
      assert.equal(avatar.object.visible, expected && !avatar.baked);
      assert.equal(world.crowd.counts.baked, Number(expected && avatar.baked));
      world.stage.scene.updateMatrixWorld();
      if (expected && !avatar.baked) assert.equal(avatar.object.matrixWorld.elements[14], z);
    }
    world.crowd.postTick();
    assert.equal(avatar.object.visible, true);
  };
  frame(-8, 0, true);
  assert.equal(avatar.rigged, false);
  assert.equal(world.stage.scene.getObjectByName('avatar bodies').geometry.instanceCount, 1);
  for (let i = 0; i < 10; i++) frame(5 + i, 0, false);
  frame(-25, 0, false);
  assert.equal(avatar.sprite, true);
  frame(-20, 0, false);
  assert.equal(solves, 1);
  frame(-17, 0, true);
  frame(-17, Math.PI, false);
  frame(-17, 0, true);
  assert.equal(solves, 3);
  frame(-4.5, 0, true);
  assert.equal(avatar.rigged, false, 'avoid flapping at five metres');
  frame(-4, 0, true);
  assert.equal(avatar.rigged, true);
  assert.equal(avatar.object.children.find(child => child.isSkinnedMesh).bindMode, THREE.DetachedBindMode);
  frame(-4.5, 0, true);
  assert.equal(avatar.rigged, true);
  frame(-6, 0, true);
  assert.equal(avatar.rigged, false);
  remote.play('wave', 0.3);
  frame(-10, 0, true);
  assert.equal(avatar.rigged, true, 'gestures need a rig');
  for (let i = 0; i < 8; i++) frame(-10, 0, true);
  assert.equal(avatar.rigged, false);
  avatar.wear();
  frame(-10, 0, true);
  assert.ok(avatar.ghost);
});

test('sprites share a two-triangle plane, reuse tiles and follow interior visibility', async () => {
  const { AvatarSprites } = await import('../extras/avatar/AvatarSprites.ts');
  const sprites = new AvatarSprites();
  const street = new THREE.Group(), inside = new THREE.Group(), eye = new THREE.Vector3();
  const people = Array.from({ length: 65 }, (_, i) => ({
    where: 'street', object: new THREE.Group(), gone: 0, design: compileAvatar([['head', '#' + i.toString(16).padStart(6, '0'), ...box.slice(2)]]),
  }));
  sprites.draw(people, eye, street);
  assert.deepEqual(street.children.map(m => m.count), [64, 1]);
  assert.equal(street.children[0].geometry.index.count, 6);
  let texture;
  street.children[0].material.colorNode.traverse((node) => { if (node.isTextureNode) texture = node.value; });
  assert.ok(texture.image.data.some(v => v !== 0));
  assert.equal(texture.version, 64);
  sprites.draw(people.slice(1, 64), eye, street);
  assert.equal(street.children.length, 1);
  assert.equal(texture.version, 64);
  sprites.draw(people.slice(0, 64), eye, street);
  assert.equal(texture.version, 64, 'a returning design still has its tile');
  sprites.draw(people.slice(1), eye, street);
  assert.equal(texture.version, 65, 'only the new design needs a tile when the sheet is full');
  const person = people[0];
  inside.visible = false;
  inside.add(person.object);
  person.where = 'inside';
  sprites.draw([person], eye, street);
  assert.equal(street.children.length, 0);
  assert.equal(inside.getObjectByName('avatar sprites').count, 1);
  sprites.dispose();
  assert.deepEqual(inside.children, [person.object]);
});

test('the crowd has 32 distinct avatar meshes that peers can wear', async () => {
  const { samples } = await import('../extras/avatar/AvatarSamples.ts');
  assert.equal(samples.length, 32);
  const meshes = new Set();
  for (const drawing of samples) {
    const design = compileAvatar(drawing);
    const received = unpackAvatar(design.code);
    assert.equal(received.triangles, design.triangles);
    assert.ok(received.triangles <= 500);
    meshes.add(received.geometry.attributes.position.array.join(','));
    received.geometry.dispose();
    design.geometry.dispose();
  }
  assert.equal(meshes.size, 32);
});

test('a shared drawing releases geometry only after the last wearer leaves', () => {
  const drawing = compileAvatar([gem]);
  let disposed = 0;
  drawing.geometry.addEventListener('dispose', () => disposed++);
  const a = new Avatar('ab', 1, true), b = new Avatar('cd', 2, true);
  a.wear(drawing);
  b.wear(unpackAvatar(drawing.code));
  assert.equal(a.design, b.design);
  assert.equal(a.rigged || b.rigged, false);
  a.dispose();
  assert.equal(disposed, 0);
  b.dispose();
  assert.equal(disposed, 1);
  assert.notEqual(unpackAvatar(drawing.code), drawing);
});

test('a baked stride reconstructs the procedural walk from the shared skeleton', async () => {
  const { bakePoses, sampleRows } = await import('../extras/avatar/AvatarBake.ts');
  const { createRig, measure } = await import('../extras/avatar/AvatarSkeleton.ts');
  const { Pose } = await import('../extras/avatar/AvatarPose.ts');
  const { animations } = await import('../extras/avatar/AvatarAnimations.ts');
  const table = bakePoses(), { width, data } = table.image;
  const rig = createRig(measure());
  const pose = new Pose();
  assert.ok(data.every(Number.isFinite));
  for (const phase of [0, 0.25, -0.5, 1.75]) {
    const rows = sampleRows(new THREE.Vector3(), 0, phase, 1.6, false, false);
    assert.equal(rows.z, 0);
    animations.walk(pose.reset(), { phase, speed: 1.6, forward: 1.6, strafe: 0, time: 0, seed: 0 });
    pose.apply(rig);
    rig.root.updateMatrixWorld(true);
    rig.skeleton.update();
    const baked = data.subarray(rows.x * width * 4, (rows.x + 1) * width * 4);
    assert.ok(rig.skeleton.boneMatrices.every((value, i) => Math.abs(value - baked[i]) < 1e-5));
  }
  table.dispose();
  rig.skeleton.dispose();
});

test('a batched drawing faces the way its person looks, all the way round', async () => {
  const { AvatarBatches } = await import('../extras/avatar/AvatarBatches.ts');
  const { Avatar } = await import('../extras/avatar/Avatar.ts');
  const { variant } = await import('../extras/avatar/AvatarSamples.ts');
  const batches = new AvatarBatches(), street = new THREE.Group(), design = compileAvatar(variant(0));
  for (let eighth = -3; eighth <= 4; eighth++) {
    const yaw = (eighth * Math.PI) / 4, avatar = new Avatar('1370a000', 0.5, true);
    const head = { position: new THREE.Vector3(0, 1.6, 0), rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) };
    avatar.wear(design);
    avatar.batch(10, false);
    avatar.drive({ position: new THREE.Vector3(), head, left: null, right: null }, 1 / 60, false);
    batches.draw([avatar], new THREE.Vector3(), street);
    const drawn = street.children[0].geometry.attributes.place.getW(0);
    assert.ok(Math.cos(drawn - yaw) > 0.9999, `drawn at ${drawn}, and looks at ${yaw}`);
    avatar.dispose();
  }
  batches.dispose();
});

test('batches pack unique and repeated drawings, preserving the interior parent and clearing stale instances', async () => {
  const { AvatarBatches } = await import('../extras/avatar/AvatarBatches.ts');
  const { variant } = await import('../extras/avatar/AvatarSamples.ts');
  const batches = new AvatarBatches(), eye = new THREE.Vector3();
  const street = new THREE.Group(), inside = new THREE.Group();
  const people = Array.from({ length: 65 }, (_, i) => {
    const object = new THREE.Group();
    object.position.set(i, 1, 0);
    return { where: 'street', object, rows: new THREE.Vector3(1, 2, 0.25), lift: 0.1, gone: 0, design: compileAvatar(variant(i)) };
  });
  batches.draw(people, eye, street);
  assert.deepEqual(street.children.map(m => m.geometry.instanceCount), [64, 1]);
  const second = street.children[1];
  const samples = second.geometry.attributes.pose;
  assert.deepEqual([samples.getX(0), samples.getY(0), samples.getZ(0), samples.getW(0)], [1, 2, 0.25, 0]);
  assert.equal(second.geometry.attributes.place.getX(0), 64);
  batches.draw(people.slice(1).reverse(), eye, street);
  assert.equal(second.geometry.attributes.place.getX(0), 64, 'a disappearing wearer must not reshuffle the pages');
  const a = people[1];
  batches.draw(Array(100).fill(a), eye, street);
  assert.equal(street.children.length, 1);
  assert.equal(street.children[0].geometry.instanceCount, 100);
  assert.equal(street.children[0].geometry.drawRange.count, a.design.triangles * 3);
  inside.add(a.object);
  a.where = 'inside';
  inside.visible = false;
  batches.draw([a], eye, street);
  assert.equal(street.children.length, 0);
  assert.equal(inside.getObjectByName('avatar bodies').geometry.instanceCount, 1);
  batches.dispose();
  assert.deepEqual(inside.children, [a.object]);
  for (const person of people) person.design.geometry.dispose();
});
