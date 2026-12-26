// What somebody else is seen on: that very mount, and until it can be drawn what comes in its place (../extras/avatar/MountRiders.ts,
// ../systems/ClientMounts.ts). How its file comes over the wire is in ./person-files.test.mjs.
// Run with node --test packages/engine/tests/mount-riders.test.mjs
//
// The street has the real people, their files, avatars and mounts, and neither a network nor a renderer: the test says when a file comes and when a mount
// is painted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { compileMount, unpackMount } = await import('../extras/avatar/MountDesign.ts');
const { DESIGN_BYTES } = await import('../extras/avatar/AvatarDesign.ts');
const { MountModel } = await import('../extras/avatar/MountModel.ts');
const { compileRecipe } = await import('../extras/avatar/MountRecipe.ts');
const { motorbike } = await import('../extras/avatar/MountKit.ts');
const { deviceDraft, newSecret, readStatement, sign } = await import('../extras/nostr/nostr.ts');
const { compileAvatar } = await import('../extras/avatar/AvatarDesign.ts');
const { ClientEntities } = await import('../systems/ClientEntities.ts');
const { ClientMounts } = await import('../systems/ClientMounts.ts');
const { ClientPersonFiles, fileText } = await import('../systems/ClientPersonFiles.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i)), color = '#d5273a';
const codeOf = (bytes) => btoa(String.fromCharCode(...bytes));
const bytesOf = (code) => Uint8Array.from(atob(code), (one) => one.charCodeAt(0));
/** A box on two wheels, another one for every number. It is packed and no more, so that no page has a mesh of it yet. */
const recipe = (n) => codeOf(compileRecipe({ parts: [{ color, box: [0, 500, 0, 400 + n, 400, 800] }], wheels: { fore: ['body', 0, 300, -600, 300, 120], rear: ['body', 0, 300, 600, 300, 120] }, paint: [{ color: '#102030' }] }).bytes);
/** What a statement says of the file number `n`, which has this code, or never comes. */
const fileOf = (n, code = btoa('x'.repeat(100))) => fileText(n.toString(16).padStart(64, '0'), bytesOf(code).length);
const HUMAN = compileAvatar({ body: 'humanoid', look: { hair: '#c8553d', cloth: '#3a5f9f' }, parts: [] });

/** The street of a page, whose eye is at 0,0. Everybody who comes is told of as a network does, and `frame` is one picture. */
function street(t) {
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  const calls = [], emit = (name, ...given) => calls.forEach(([on, call]) => on === name && call(...given));
  const old = new Set(), asked = [], after = [];
  const network = {
    on: (...call) => calls.push(call),
    setPersonFile() {},
    wantPersonFile: (kind, peer, file) => {
      if (file) asked.push([peer, file.text]);
      if (file && old.has(peer)) after.push(() => emit('personFileMissed', peer, file.name));
    },
  };
  const world = {
    time: 1, network, programs: { knows: () => false }, interiors: {}, crowd: { needsPose: () => true }, avatars: { on() {} }, account: { setMount() {} }, userFolder: { on() {} }, paint: { near() {}, failed: () => false },
    graphics: { view: new THREE.PerspectiveCamera(), rig: new THREE.Object3D(), renderer: {}, on() {} },
  };
  world.stage = new ClientStage(world);
  const entities = (world.entities = new ClientEntities(world)), files = (world.personFiles = new ClientPersonFiles(world)), mounts = new ClientMounts(world);
  entities.player = { body: { position: new THREE.Vector3() }, lateUpdate() {} };
  entities.start();
  files.start();
  mounts.start();
  const going = new Map();
  /** What is in the picture of somebody, and what of the ride. */
  const seen = (peer) => {
    const { avatar, root } = entities.people.get(peer), { mount } = avatar;
    if (!avatar.object.visible) return assert.deepEqual([root.active, mount?.object.visible ?? false], [false, false], 'nothing of them is there'), 'nobody';
    assert.equal(root.active, true);
    return mount ? (assert.equal(mount.object.visible, true), mount.design.code) : avatar.floats ? 'floating' : 'on foot';
  };
  const one = {
    world, entities, old, asked, seen, emit,
    now: () => clock,
    up: (peer) => entities.people.get(peer).avatar.up,
    /** Somebody who goes north at `speed`, from `away` metres in front of the eye. */
    come: (peer, away = 10, speed = 0) => {
      emit('peerJoined', peer, peer.padEnd(64, '0'));
      entities.people.get(peer).avatar.wear(HUMAN);
      going.set(peer, { z: -away, speed, sent: -1e9 });
    },
    says: (peer, mount, mountFile) => emit('peerAbout', peer, new TextEncoder().encode(JSON.stringify({ mount, mountFile }))),
    goes: (peer, speed) => { going.get(peer).speed = speed; },
    brings: (peer, file, code) => emit('personFile', peer, file.split(':')[0], bytesOf(code)),
    /** One picture of the world, `ms` after the last. Poses come before the people are moved, and what is worked out elsewhere has time to. */
    frame: async (ms = 16) => {
      clock += ms;
      world.time = clock / 1000;
      files.update();
      mounts.update(ms / 1000);
      for (const call of after.splice(0)) call();
      for (const [peer, one] of going) {
        one.z -= (one.speed * ms) / 1000;
        if (clock - one.sent < 100 || !entities.people.has(peer)) continue;
        one.sent = clock;
        const pose = new Float32Array(29);
        pose.set([0, 0, one.z, 0, 0, -one.speed, 0, 1.5, one.z, 0, 0, 0, 1]);
        emit('peerPose', peer, pose, clock, 100);
      }
      entities.lateUpdate(ms / 1000);
      await new Promise((done) => setTimeout(done));
    },
    /** Has something come in while a picture is worked on, as most of it does. */
    during: (call) => after.push(call),
    frames: async (ms, each = () => {}) => { for (const end = clock + ms; clock < end;) { await one.frame(); each(); } },
  };
  return one;
}
/** Has the pictures of a mount be there. */
const paint = (code) => unpackMount(code).model.wear({ layer: 1, size: 1, x: 0, y: 0 });
const made = (code) => unpackMount(code).model.ready;

test('whoever comes riding is not in the picture until their mount can be drawn, and is in the saddle then', async (t) => {
  const { world, entities, come, says, brings, frame, frames, seen, up, asked, now } = street(t), look = recipe(1), file = fileOf(1, look);
  come('ann', 100, 15);
  says('ann', 'motorbike', file);
  await frame();
  const began = now(), { avatar } = entities.people.get('ann');
  assert.equal(seen('ann'), 'nobody');
  assert.ok(entities.people.get('ann').drawn(), 'whoever asks where they are is told');
  // Who stood there as one of a crowd far away stays until they come.
  world.graphics.streetDistance = 350;
  const told = () => entities.crowd(true, [{ id: 7, position: entities.people.get('ann').drawn().position.toArray(), velocity: [0, 0, -15], hue: [1, 2] }]);
  told();
  const crowd = entities.far.get(7).avatar.object;
  await frames(300, () => { told(); assert.deepEqual([seen('ann'), crowd.visible], ['nobody', true]); });
  assert.deepEqual(asked, [['ann', file]], 'from 100 m away, once');
  brings('ann', file, look);
  while (!made(look)) { await frame(); assert.equal(seen('ann'), 'nobody'); }
  await frames(100, () => assert.equal(seen('ann'), 'nobody', 'it is not painted'));
  paint(look);
  await frame();
  assert.equal(seen('ann'), look);
  assert.ok(now() - began < 1000);
  // No step up, no foot on the ground, and its springs feel nothing.
  assert.equal(avatar.from, undefined);
  for (let i = 0; i < 20; i++) {
    assert.equal(up('ann'), 1);
    assert.ok(avatar.mount.still < 0.01 && Math.abs(avatar.mount.load) < 0.1 && Math.abs(avatar.mount.forward - 15) < 1.5, `${avatar.mount.still} ${avatar.mount.load} ${avatar.mount.forward}`);
    await frame();
  }
  told();
  await frame();
  assert.equal(crowd.visible, false);
});

test('whoever comes on a mount that is known is there with their first pose, and so is whoever rides what everybody has', async (t) => {
  const { come, says, brings, frame, seen, up, entities, during, asked } = street(t), look = recipe(2), file = fileOf(2, look);
  brings('eve', file, look);
  await unpackMount(look).model.bring();
  paint(look);
  for (const [peer, said, code] of [['ann', file, look], ['bob', undefined, 'motorbike']]) {
    come(peer, 50, 15);
    says(peer, 'motorbike', said);
    await frame();
    assert.deepEqual([seen(peer), up(peer)], [code, 1]);
    await frame();
    assert.ok(entities.people.get(peer).avatar.mount.still < 0.01, 'they were on their way');
  }
  // What they say comes in the middle of a picture, and their pose with it.
  during(() => { come('eve', 20, 15); says('eve', 'motorbike', file); });
  await frame();
  assert.equal(seen('eve'), 'nobody');
  await frame();
  assert.deepEqual([seen('eve'), up('eve')], [look, 1]);
  assert.deepEqual(asked, []);
});

test('whoever was seen on foot stays so until their mount can be drawn, and then gets on, once', async (t) => {
  const { come, says, brings, frame, frames, seen, up } = street(t), look = recipe(3), file = fileOf(3, look);
  come('ann');
  await frames(200);
  assert.equal(seen('ann'), 'on foot');
  says('ann', 'motorbike', file);
  await frames(400, () => assert.deepEqual([seen('ann'), up('ann')], ['on foot', 0]));
  brings('ann', file, look);
  while (!made(look)) { await frame(); assert.equal(seen('ann'), 'on foot'); }
  paint(look);
  const steps = [];
  await frames(1000, () => steps.push(up('ann')));
  assert.equal(seen('ann'), look);
  assert.ok(steps[0] < 0.3 && steps.at(-1) === 1 && steps.every((at, i) => !i || at >= steps[i - 1]), steps.slice(0, 8).join(' '));
  says('ann');
  await frames(1000);
  assert.deepEqual([seen('ann'), up('ann')], ['on foot', 0]);
});

test('whoever changes mounts stays on the one before until the next can be drawn, and nobody sees them get on it', async (t) => {
  const { come, says, brings, frame, frames, seen, up, entities } = street(t), [first, next] = [recipe(4), recipe(5)];
  come('ann', 20, 12);
  says('ann', 'motorbike');
  await frames(300);
  for (const [n, look, before] of [[4, first, 'motorbike'], [5, next, first]]) {
    says('ann', 'motorbike', fileOf(n, look));
    await frames(300, () => assert.deepEqual([seen('ann'), up('ann')], [before, 1]));
    brings('ann', fileOf(n, look), look);
    while (!made(look)) { await frame(); assert.equal(seen('ann'), before); }
    paint(look);
    await frames(300, () => {
      assert.deepEqual([seen('ann'), up('ann')], [look, 1]);
      assert.ok(entities.people.get('ann').avatar.mount.still < 0.01);
    });
  }
  // Back on what is known, and on what everybody has.
  for (const [file, look] of [[fileOf(4, first), first], [undefined, 'motorbike']]) {
    says('ann', 'motorbike', file);
    await frame();
    await frame();
    assert.deepEqual([seen('ann'), up('ann')], [look, 1]);
  }
});

test('nobody is waited for longer than three seconds, and whoever has no look by then floats and is never on a motorbike', async (t) => {
  const { come, says, brings, frame, frames, seen, up, now, entities } = street(t), look = recipe(6), file = fileOf(6, look);
  come('walks', 5);
  await frames(100);
  come('ann', 30, 20);
  const began = now();
  for (const peer of ['ann', 'walks']) says(peer, 'motorbike', file);
  const since = {}, before = { ann: 'nobody', walks: 'on foot' };
  await frames(4000, () => {
    for (const [peer, was] of Object.entries(before)) {
      const is = seen(peer);
      if (is === 'floating') since[peer] ??= now() - began;
      else assert.deepEqual([is, since[peer]], [was, undefined]);
    }
    // Saying it over and over buys no time.
    if (now() % 5 === 0) says('ann', 'motorbike', file);
  });
  for (const ms of [since.ann, since.walks]) assert.ok(ms >= 3000 && ms < 3100, `${ms}`);
  // They hang from their heads, off the ground, and do not walk.
  const { avatar } = entities.people.get('ann');
  assert.deepEqual([avatar.locomotion.floating, avatar.sprite], [1, false]);
  // It comes after all, and has its time to be painted.
  brings('ann', file, look);
  while (!made(look)) await frame();
  await frames(500, () => assert.deepEqual([seen('ann'), seen('walks')], ['floating', 'floating']));
  paint(look);
  await frame();
  for (const peer of ['ann', 'walks']) assert.deepEqual([seen(peer), up(peer)], [look, 1], 'nobody sees them get on');
  says('ann');
  await frames(1000);
  assert.deepEqual([seen('ann'), avatar.locomotion.floating], ['on foot', 1], 'at 20 m/s they glide, as anybody does');
  // Whoever joins again is somebody new, and is waited for as long.
  says('ann', 'motorbike', fileOf(60));
  await frames(3100);
  assert.equal(seen('ann'), 'floating');
  come('ann', 30, 20);
  says('ann', 'motorbike', fileOf(60));
  await frames(2900, () => assert.equal(seen('ann'), 'nobody'));
});

test('a mount that has its mesh and is not painted within three seconds is there in plain colours', async (t) => {
  const { come, says, brings, frame, frames, seen, up, now } = street(t), look = recipe(7), file = fileOf(7, look);
  come('ann');
  says('ann', 'motorbike', file);
  await frame();
  const began = now();
  brings('ann', file, look);
  await frames(2900, () => assert.equal(seen('ann'), 'nobody'));
  await frames(200);
  assert.deepEqual([seen('ann'), up('ann'), made(look), unpackMount(look).model.painted], [look, 1, true, false]);
  assert.ok(now() - began < 3200);
});

test('whoever cannot be asked, or whose look is no good, floats at once, and nobody is asked for that again', async (t) => {
  const { come, says, brings, frame, frames, seen, asked, old } = street(t), whole = bytesOf(recipe(8)), unbuilt = recipe(9);
  old.add('old');
  come('old');
  says('old', 'motorbike', fileOf(80));
  await frame();
  await frame();
  assert.equal(seen('old'), 'floating');
  // The last can be read, but no mesh can be made of it.
  const { bring } = MountModel.prototype;
  t.mock.method(MountModel.prototype, 'bring', function () { return btoa(String.fromCharCode(...this.bytes)) === unbuilt ? Promise.resolve(false) : bring.call(this); });
  const bad = [Uint8Array.of(5), whole.slice(0, -1), Uint8Array.of(...whole, 0), new Uint8Array(4096).fill(255), new Uint8Array(4096), bytesOf(unbuilt)];
  asked.length = 0;
  for (const [i, bytes] of bad.entries()) {
    const peer = `peer ${i}`, file = fileText((100 + i).toString(16).padStart(64, '0'), bytes.length);
    come(peer);
    says(peer, 'motorbike', file);
    await frame();
    await frame();
    assert.equal(seen(peer), 'nobody');
    brings(peer, file, btoa(String.fromCharCode(...bytes)));
    await frames(80);
    assert.equal(seen(peer), 'floating', `look ${i}`);
    for (const again of [peer, `another ${i}`]) {
      if (again !== peer) come(again);
      says(again, 'motorbike', file);
      await frame();
      assert.equal(seen(again), 'floating');
    }
    assert.equal(asked.length, i + 1);
  }
  // One that no mount can have is not asked for, and whoever says none rides what `mount` says.
  asked.length = 0;
  for (const [i, said] of [fileText('ab'.repeat(32), 4_097), 'no file', null, 7].entries()) {
    come(`wrong ${i}`);
    says(`wrong ${i}`, 'motorbike', said);
    await frame();
    assert.equal(seen(`wrong ${i}`), 'floating');
  }
  come('eve');
  says('eve', 'motorbike');
  await frame();
  assert.deepEqual([seen('eve'), asked], ['motorbike', []]);
});

test('everybody who is linked is asked as soon as they say it, the nearest first, and one alone of those who ride the same', async (t) => {
  const { come, says, brings, frame, frames, seen, asked, entities } = street(t), look = recipe(10), BOAT = fileOf(10, look);
  for (const [peer, away] of [['far', 140], ['near', 5], ['middle', 60]]) come(peer, away);
  await frame();
  for (const [i, peer] of ['far', 'near', 'middle'].entries()) says(peer, 'motorbike', fileOf(200 + i));
  await frame();
  assert.deepEqual(asked, [['near', fileOf(201)], ['middle', fileOf(202)], ['far', fileOf(200)]]);
  asked.length = 0;
  for (const [i, peer] of ['ann', 'bob', 'eve'].entries()) {
    come(peer, 10 + i);
    says(peer, 'motorbike', BOAT);
  }
  await frames(200);
  assert.deepEqual(asked, [['ann', BOAT]]);
  // Without an answer it is somebody else's turn, and at once if whoever was asked leaves.
  await frames(1500);
  assert.deepEqual(asked, [['ann', BOAT], ['bob', BOAT]]);
  entities.peerLeft('bob');
  await frame();
  assert.equal(asked.length, 2, 'the network has not said it');
  brings('ann', BOAT, look);
  while (!made(look)) await frame();
  paint(look);
  await frame();
  assert.deepEqual([seen('ann'), seen('eve')], [look, look]);
  await frames(3000);
  assert.equal(asked.length, 2);
});

test('inside a block nobody on the street is waited for, and their time begins as the street is in the picture again', async (t) => {
  const { world, come, says, frame, frames, seen } = street(t);
  world.interiors.drawn = 'a block';
  come('ann');
  says('ann', 'motorbike', fileOf(300));
  await frames(5000);
  assert.equal(seen('ann'), 'nobody');
  world.interiors.drawn = undefined;
  await frames(2900, () => assert.equal(seen('ann'), 'nobody'));
  await frames(200);
  assert.equal(seen('ann'), 'floating');
});

test('of a dozen who come at once no more than four meshes are worked out at a time, and one look is read in a picture', async (t) => {
  const { come, says, brings, frame, seen } = street(t), looks = many(12, (i) => recipe(400 + i));
  let abreast = 0, most = 0;
  const { bring } = MountModel.prototype;
  t.mock.method(MountModel.prototype, 'bring', function () {
    most = Math.max(most, ++abreast);
    return bring.call(this).finally(() => { abreast--; });
  });
  for (const [i, look] of looks.entries()) {
    come(`peer ${i}`, 5 + i);
    says(`peer ${i}`, 'motorbike', fileOf(400 + i, look));
    brings(`peer ${i}`, fileOf(400 + i, look), look);
  }
  for (let left = 200; left && !looks.every(made); left--) await frame();
  assert.ok(looks.every(made) && most <= 4, `${most}`);
  looks.forEach(paint);
  await frame();
  assert.deepEqual(looks.map((_, i) => seen(`peer ${i}`)), looks);
});

test('whatever a stranger brings is taken without a throw', async (t) => {
  const { come, says, brings, frame, frames, seen } = street(t), bytes = bytesOf(compileMount(motorbike.look).code);
  for (let i = 0; i < 60; i++) {
    const wild = bytes.slice(), file = fileText((500 + i).toString(16).padStart(64, '0'), bytes.length);
    for (let k = 0; k < 3; k++) wild[(i * 131 + k * 977) % wild.length] = (i * 7919 + k * 31) % 256;
    come(`peer ${i}`);
    says(`peer ${i}`, 'motorbike', file);
    brings(`peer ${i}`, file, btoa(String.fromCharCode(...wild)));
    await frame();
  }
  await frames(3200);
  for (let i = 0; i < 60; i++) assert.ok(!['nobody', 'motorbike'].includes(seen(`peer ${i}`)), `${i}`);
});

test('a statement has room for the longest name, the largest drawing and the file of a mount, and what gives way is the mount', async () => {
  const { ClientAccount } = await import('../systems/ClientAccount.ts');
  const identity = 'cd'.repeat(32), device = sign(newSecret(), deviceDraft(identity, '\\'.repeat(24))), drawing = 'A'.repeat(Math.ceil(DESIGN_BYTES / 3) * 4);
  const [mountFile, avatarFile] = [4_096, 65_536].map((length, i) => fileText(`${i}`.repeat(64), length));
  let last;
  // The network takes so many bytes, and the page puts the account beside what it has said.
  const whole = (bytes) => new TextEncoder().encode(JSON.stringify({ ...device, ...JSON.parse(new TextDecoder().decode(bytes)) }));
  const account = new ClientAccount({ network: { setAbout: (bytes) => (!bytes.length || whole(bytes).length <= 2048) && !!(last = bytes) } });
  const read = () => JSON.parse(new TextDecoder().decode(last)), length = () => whole(last).length;
  account.setMount('motorbike', mountFile);
  account.setAvatar(undefined, avatarFile);
  assert.deepEqual(read(), { avatarFile, mount: 'motorbike', mountFile });
  console.log(`${length()} of 2048 bytes with the longest name, an avatar's file and a mount's`);
  account.setAvatar(drawing);
  assert.deepEqual(read(), { avatar: drawing, mount: 'motorbike', mountFile });
  console.log(`${length()} of 2048 bytes with the longest name, the largest drawing and a mount's file`);
  assert.equal(readStatement(whole(last), identity).name, '\\'.repeat(24));
  // No page says both of its avatar.
  account.setAvatar(drawing, avatarFile);
  console.log(`${length()} of 2048 bytes with all of them, of which ${Object.keys(read()).join(' and ')} are said`);
  account.setAvatar(drawing);
  account.setMount('motorbike');
  assert.deepEqual(read(), { avatar: drawing, mount: 'motorbike' }, 'the file goes with the mount');
  account.setMount();
  assert.deepEqual(read(), { avatar: drawing });
});
