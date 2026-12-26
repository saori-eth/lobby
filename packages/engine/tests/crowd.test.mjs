// Ghosts drawn together (../extras/avatar/AvatarCrowd.ts) and worked out less often far off (`Avatar.rate`), without a
// renderer: what is looked at is which level each person takes, which particles a level keeps and what is
// written for each person. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three/webgpu';

import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { AvatarCrowd, CROWD_LEVELS, CROWD_STRIDE, crowdLevel, crowdSubset } = await import('../extras/avatar/AvatarCrowd.ts');
const { KIND, seedParticles } = await import('../extras/avatar/AvatarGhost.ts');
const { Mount, rearedEye } = await import('../extras/avatar/Mount.ts');
const { compileMount } = await import('../extras/avatar/MountDesign.ts');
const { motorbike } = await import('../extras/avatar/MountKit.ts');

/** A ghost standing `z` metres down -Z from the origin, driven once. */
function ghost(z, x = 0) {
  const avatar = new Avatar('1370a000', 0.5);
  const drive = {
    position: new THREE.Vector3(x, 0, -z),
    head: { position: new THREE.Vector3(x, 1.6, -z), rotation: new THREE.Quaternion() },
    left: null,
    right: null,
  };
  avatar.drive(drive, 1 / 60, true);
  return { avatar, drive };
}

/** A camera at the origin, looking down -Z, as the page's is once it has been placed. */
function camera() {
  const eye = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000);
  eye.updateMatrixWorld();
  return eye;
}

test('a level is taken by distance, and a nearer one only well inside its edge', () => {
  assert.equal(crowdLevel(5, -1), 0);
  assert.equal(crowdLevel(CROWD_LEVELS[0].upTo + 1, -1), 1);
  assert.equal(crowdLevel(500, -1), CROWD_LEVELS.length - 1);
  // Coming nearer, somebody at level 1 stays there just inside level 0's edge, and goes when well inside it.
  assert.equal(crowdLevel(CROWD_LEVELS[0].upTo - 0.5, 1), 1);
  assert.equal(crowdLevel(CROWD_LEVELS[0].upTo * 0.8, 1), 0);
  // Going away there is no such room.
  assert.equal(crowdLevel(CROWD_LEVELS[0].upTo + 0.01, 0), 1);
});

test('a level keeps each kind in its order, the eyes whole enough to be eyes, and gives off the light of the whole', () => {
  const { source } = seedParticles();
  const kinds = Array.from({ length: source.length / 4 }, (_, i) => source[i * 4 + 3]);
  for (const { particles } of CROWD_LEVELS) {
    const count = Math.min(particles, kinds.length);
    const { keep, thinned } = crowdSubset(kinds, count);
    assert.ok(Math.abs(keep.length - count) <= count * 0.15 + 60, `${keep.length} kept of ${count}`);
    assert.deepEqual(keep, [...keep].sort((a, b) => a - b), 'in the order they are drawn');
    assert.ok(keep.filter((i) => kinds[i] === KIND.EYES).length >= 24, 'the eyes');
    for (const kind of Object.values(KIND)) {
      const whole = kinds.filter((each) => each === kind).length;
      const light = keep.reduce((sum, i, n) => sum + (kinds[i] === kind ? thinned[n] : 0), 0);
      assert.ok(Math.abs(light - whole) < whole * 0.02 + 1, `kind ${kind}: ${light} for ${whole}`);
    }
  }
  assert.equal(crowdSubset(kinds, kinds.length).keep.length, kinds.length, 'the nearest level is the whole cloud');
});

test('a ghost on the ground hangs from its head at any speed, and never strides', () => {
  for (const speed of [0, 1.6, 3, 6]) {
    const { avatar, drive } = ghost(0);
    const palms = [];
    for (let frame = 0; frame < 240; frame++) {
      drive.position.z -= speed / 60;
      drive.head.position.z -= speed / 60;
      avatar.drive(drive, 1 / 60, false);
      if (frame < 120) continue;
      const { head, left, right } = avatar.ghost.data;
      const [x, , z] = head.elements.slice(12);
      assert.ok(Math.hypot(x, z) < 1e-6, `the head sways by ${Math.hypot(x, z)} m at ${speed} m/s`);
      palms.push([left.clone(), right.clone()]);
    }
    // A stride swings the hands by over a metre a second. Hanging, they only drift.
    for (let i = 1; i < palms.length; i++) for (const side of [0, 1]) {
      const pace = palms[i][side].distanceTo(palms[i - 1][side]) * 60;
      assert.ok(pace < 0.3, `a hand swings at ${pace} m/s at ${speed} m/s`);
    }
    avatar.dispose();
  }
});

test('the wake of the ghost is drawn out by a climb and gathered by a fall, and stays below the head', () => {
  const end = (speed) => {
    const { avatar, drive } = ghost(0);
    drive.position.y = 100;
    for (let frame = 0; frame < 180; frame++) {
      drive.position.y += speed / 60;
      drive.head.position.y = drive.position.y + 1.6;
      avatar.drive(drive, 1 / 60, false);
    }
    return avatar.ghost.data.farWake.y;
  };
  const [falling, still, climbing] = [-30, 0, 21.6].map(end);
  assert.ok(climbing < still && still < falling && falling < -0.5, `${climbing}, ${still} and ${falling} m from the head`);
});

test('the wake of a ghost trails behind it whichever way it goes, on foot and on a mount', () => {
  const design = compileMount(motorbike.look), up = new THREE.Vector3(0, 1, 0);
  for (const [name, speed, rear] of [['on foot', 6], ['riding', 15, 0], ['with its front up', 15, 0.75], ['with its back up', 9, -0.5]]) {
    let north;
    for (let eighth = 0; eighth < 8; eighth++) {
      const { avatar, drive } = ghost(0);
      const { position, head } = drive, way = new THREE.Vector3(0, 0, -1).applyAxisAngle(up, (eighth * Math.PI) / 4);
      head.rotation.setFromAxisAngle(up, (eighth * Math.PI) / 4);
      if (rear !== undefined) avatar.ride(new Mount(design));
      const [height, back] = rear === undefined ? [1.6, 0] : rearedEye(design, rear);
      for (let frame = 0; frame < 180; frame++) {
        position.addScaledVector(way, speed / 60);
        head.position.copy(position).addScaledVector(way, -back).setY(height);
        avatar.drive(drive, 1 / 60, false);
      }
      const end = avatar.ghost.data.farWake.clone().applyQuaternion(avatar.object.quaternion);
      const behind = -end.dot(way);
      assert.ok(behind > 0.1 * speed, `${name}, ${eighth * 45} degrees from north, it ends ${behind} m behind`);
      assert.ok(rear === undefined || Math.abs(end.y) < 0.4 * behind, `${name} it goes ${end.y} m up over ${behind} m`);
      north ??= behind;
      assert.ok(Math.abs(behind - north) < 0.01, `${name} it ends ${behind} m behind at ${eighth * 45} degrees and ${north} m to the north`);
      avatar.dispose();
    }
  }
});

test('a body far off is worked out at its rate, and is carried along in between', () => {
  const { avatar, drive } = ghost(0);
  const hips = avatar.object.getObjectByName('hips');
  avatar.rate = 0.2;
  const worked = [];
  let last = hips.position.clone();
  for (let frame = 1; frame <= 60; frame++) {
    drive.position.x += 0.05;
    drive.head.position.x += 0.05;
    avatar.drive(drive, 1 / 60, true);
    assert.equal(avatar.object.position.x, drive.position.x, 'where its person is, in every frame');
    if (!hips.position.equals(last)) worked.push(frame);
    last = hips.position.clone();
  }
  // About five times in a second, not sixty.
  assert.ok(worked.length >= 4 && worked.length <= 6, `worked out in frames ${worked}`);
  // The particles' clock goes on in every frame all the same.
  const clock = avatar.ghost.data.clock;
  avatar.drive(drive, 1 / 60, true);
  assert.ok(avatar.ghost.data.clock > clock);
});

test('the crowd draws each person at the level of their distance, and nobody behind the eye or farther off than people are seen', () => {
  const crowd = new AvatarCrowd();
  const people = [5, 25, 80, 200, 600].map((z) => ghost(z).avatar);
  const behind = ghost(-20).avatar;
  crowd.draw([...people, behind], camera(), 400);
  // Within 400 m: one at each level; the one at 600 m and the one behind the eye are not drawn.
  assert.deepEqual(crowd.drawn, [1, 1, 1, 1]);
  assert.equal(crowd.members, 4);
});

test('what is written for a person is where their head is in the world, and their colours and clock', () => {
  const crowd = new AvatarCrowd();
  const { avatar } = ghost(5, 3);
  crowd.draw([avatar], camera(), 400);
  const level = crowd.object.children.find((mesh) => mesh.visible && mesh.geometry.getAttribute('crowd0'));
  const records = level.geometry.getAttribute('crowd0').data.array;
  const record = records.subarray(0, CROWD_STRIDE);
  // Where the head is: x and z as the person stands, y about at the eye.
  assert.ok(Math.abs(record[3] - 3) < 0.3, `x ${record[3]}`);
  assert.ok(Math.abs(record[11] + 5) < 0.3, `z ${record[11]}`);
  assert.ok(record[7] > 1.2 && record[7] < 1.9, `y ${record[7]}`);
  const { tint, accent, clock } = avatar.ghost.data;
  assert.deepEqual([...record.subarray(36, 39)].map((n) => n.toFixed(4)), [tint.r, tint.g, tint.b].map((n) => n.toFixed(4)));
  assert.deepEqual([...record.subarray(40, 43)].map((n) => n.toFixed(4)), [accent.r, accent.g, accent.b].map((n) => n.toFixed(4)));
  assert.equal(record[39], Math.fround(clock));
});

test('somebody far off has the colours of their two bytes, as they will have when linked', async () => {
  const { hueIdentity } = await import('../entities/PlayerFar.ts');
  const { identityHue } = await import('../extras/world/tint.ts');
  const identity = '9a3b7c11'.padEnd(64, 'e');
  const far = hueIdentity([0x9a, 0x7c]);
  assert.equal(far.length, 64);
  // The colours are taken from the first and the third byte; what is left out moves them by less than 1/256 of a turn.
  assert.ok(Math.abs(identityHue(far) - identityHue(identity)) < 1 / 256);
  assert.ok(Math.abs(identityHue(far, 4) - identityHue(identity, 4)) < 1 / 256);
});

test('somebody far off goes on as they were told they move, and eases to where they are said to be', async () => {
  const { PlayerFar } = await import('../entities/PlayerFar.ts');
  const world = { time: 0, stage: { add() {}, remove() {} } };
  const far = new PlayerFar(world, 7, [10, 20]);
  far.tell([100, 0, -50], [2, 0, 0]);
  // Half a second on, with nothing new told, they are a metre on.
  for (let frame = 0; frame < 30; frame++) {
    world.time += 1 / 60;
    far.lateUpdate(1 / 60, false);
  }
  assert.ok(Math.abs(far.position.x - 101) < 0.15, `x ${far.position.x}`);
  assert.equal(far.avatar.object.visible, true);
  // Told of far from where they are drawn, they are put there at once; and they are hidden where somebody linked stands.
  far.tell([300, 0, -50], [0, 0, 0]);
  far.lateUpdate(1 / 60, true);
  assert.equal(far.position.x, 300);
  assert.equal(far.avatar.object.visible, false);
  far.destroy();
});
