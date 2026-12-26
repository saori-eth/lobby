// How an avatar goes between its feet and the air (../extras/avatar/AvatarLocomotion.ts and ../extras/avatar/Avatar.ts), without
// a renderer: what is looked at is the skeleton. The humanoid walks here; the ghost, which has no legs to walk
// on, is in ./crowd.test.mjs. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three';

import './resolve-ts.mjs';

globalThis.location = { search: '?avatar=humanoid' };
const { Locomotion } = await import('../extras/avatar/AvatarLocomotion.ts');
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { EYE_HEIGHT, JOINTS } = await import('../extras/avatar/AvatarSkeleton.ts');

const near = (found, expected, by, said) => assert.ok(Math.abs(found - expected) <= by, `${said}: ${found}, not ${expected}`);

/** An avatar, and the person it is driven by: `tick` moves them by their velocity and draws one frame. */
function person({ street, y = 0, eye = EYE_HEIGHT, rate = 60, seed = 0.5 }) {
  const avatar = new Avatar('1370a000', seed);
  const at = {
    avatar, street, eye, velocity: new THREE.Vector3(),
    drive: { position: new THREE.Vector3(0, y, 0), head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() }, left: null, right: null },
    place: (name) => avatar.object.getObjectByName(name).getWorldPosition(new THREE.Vector3()),
    /** The joints' places over the feet, one after the other. */
    joints: () => JOINTS.map((name) => at.place(name).sub(at.drive.position)),
    tick() {
      const { position, head } = at.drive;
      position.addScaledVector(at.velocity, 1 / rate);
      position.y = Math.max(0, position.y);
      head.position.copy(position);
      head.position.y += at.eye;
      avatar.drive(at.drive, 1 / rate, at.street);
      avatar.object.updateWorldMatrix(true, true);
    },
    run(seconds, each = () => {}) {
      for (let tick = 0; tick < Math.round(seconds * rate); tick += 1) { at.tick(); each(); }
    },
  };
  at.tick();
  return at;
}
const shadow = ({ avatar }) => avatar.object.children.find((part) => part.userData.strength !== undefined);

// Track fixed points on the actual shoe in world space, including the roll
// from heel to toe. An ankle can be moving while its sole stays put.
function sole(at, name) {
  const foot = at.avatar.object.getObjectByName(name);
  return [0.065, -0.18].map(z => foot.localToWorld(new THREE.Vector3(0, -0.08, z)));
}

test('on a floor high up in a block one walks as on the ground, and jumps and falls from there', () => {
  const pose = (high, tell) => {
    const at = person({ street: false, y: high });
    if (tell) at.drive.floor = high;
    at.velocity.z = -1.6;
    at.run(1.3);
    return at;
  };
  const ground = pose(0, false), floor = pose(150, true), air = pose(150, false);
  const apart = (one, other) => { const others = other.joints(); return Math.max(...one.joints().map((joint, i) => joint.distanceTo(others[i]))); };
  near(apart(floor, ground), 0, 1e-3, 'on a floor and on the ground');
  assert.ok(apart(air, ground) > 0.1, 'with nothing under them they glide');
  // The floor ends: what is under them now is the ground, a long way down.
  floor.drive.floor = 0;
  floor.run(1);
  assert.ok(apart(floor, ground) > 0.1, 'past its edge they are in the air');
});

test('walking plants alternating soles and running adds a flight between contacts', () => {
  for (const rate of [30, 120]) for (const speed of [-1.6, 1.6, 3, 6]) {
    const at = person({ street: false, rate });
    at.velocity.z = -speed;
    at.run(1);
    const previous = new Map(), lifted = new Set();
    let distance = 0, contacts = 0, flights = 0;
    at.run(2, () => {
      let grounded = false;
      for (const name of ['leftFoot', 'rightFoot']) {
        const points = sole(at, name), last = previous.get(name);
        const low = Math.min(...points.map(p => p.y));
        assert.ok(low >= -0.0001, `${name} through floor by ${-low} m at ${speed} m/s`);
        if (low > 0.035) lifted.add(name);
        if (low < 0.002) grounded = true;
        if (last) {
          const slide = Math.min(...points.map((p, i) =>
            p.y < 0.002 && last[i].y < 0.002 ? p.distanceTo(last[i]) : Infinity));
          if (Number.isFinite(slide)) { distance += slide; contacts++; }
        }
        previous.set(name, points);
      }
      if (!grounded) flights++;
    });
    assert.equal(lifted.size, 2);
    assert.ok(contacts > rate / 2);
    assert.ok(distance * rate / contacts < 0.1, `foot drifting at ${speed} m/s at ${rate} Hz`);
    if (speed < 2) assert.equal(flights, 0);
    else assert.ok(flights > rate / 4 && flights < rate * 1.4);
    at.avatar.dispose();
  }
});

test('the knee and ankle change speed smoothly through toe-off and heel strike', () => {
  // A jump in velocity gets more obvious at higher sampling rates. Look at
  // forward knee motion and vertical ankle motion over several full steps.
  for (const rate of [60, 240]) for (const speed of [1.15, 1.45, 1.85]) {
    const at = person({ street: false, rate });
    at.velocity.z = -speed;
    at.run(1);
    for (const side of ['left', 'right']) {
      const position = () => new THREE.Vector2(at.place(side + 'LowerLeg').z, at.place(side + 'Foot').y);
      const previous = position();
      let velocity, peakKnee = 0, peakAnkle = 0;
      at.run(1.5, () => {
        const now = position();
        const next = now.clone().sub(previous).multiplyScalar(rate);
        if (velocity) {
          peakKnee = Math.max(peakKnee, Math.abs(next.x - velocity.x) * rate);
          peakAnkle = Math.max(peakAnkle, Math.abs(next.y - velocity.y) * rate);
        }
        velocity = next;
        previous.copy(now);
      });
      assert.ok(peakKnee < 50 && peakAnkle < 35,
        `${side} at ${speed} m/s, ${rate} Hz: knee ${peakKnee}, ankle ${peakAnkle} m/s²`);
    }
    at.avatar.dispose();
  }
});

test('a jog keeps a soft support knee and recovers the heel without a high kick', () => {
  const at = person({ street: false, rate: 120 });
  at.velocity.z = -3;
  at.run(1);
  let high = 0, loaded = 0;
  at.run(2, () => {
    for (const side of ['left', 'right']) {
      const foot = at.place(side + 'Foot');
      high = Math.max(high, foot.y);
      if (sole(at, side + 'Foot').every(p => p.y > 0.001)) continue;
      const thigh = at.place(side + 'LowerLeg').sub(at.place(side + 'UpperLeg'));
      const shin = foot.sub(at.place(side + 'LowerLeg'));
      assert.ok(thigh.angleTo(shin) > THREE.MathUtils.degToRad(18), 'knee locked before toe-off');
      loaded++;
    }
  });
  assert.ok(loaded > 100);
  assert.ok(high > 0.28 && high < 0.41, `heel recovery at ${high} m`);
  at.avatar.dispose();
});

test('turning in place steps around the pivot and a shuffle keeps the feet apart', () => {
  const at = person({ street: false });
  const up = new THREE.Vector3(0, 1, 0);
  let lift = 0;
  for (let frame = 0; frame < 60; frame++) {
    at.drive.head.rotation.setFromAxisAngle(up, Math.PI * frame / 120);
    at.tick();
    const heights = ['leftFoot', 'rightFoot'].map(name => at.place(name).y - 0.08);
    lift = Math.max(lift, ...heights);
    near(Math.min(...heights), 0, 0.001, 'support foot');
  }
  assert.ok(lift > 0.025);
  at.run(1);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(at.drive.head.rotation);
  for (const direction of [-1, 1]) {
    at.velocity.copy(right).multiplyScalar(1.5 * direction);
    at.run(1.5, () => {
      const separation = at.place('rightFoot').sub(at.place('leftFoot'));
      assert.ok(separation.dot(right) > 0.045, 'feet crossed');
    });
  }
  at.velocity.setScalar(0);
  at.run(1);
  const before = at.place('leftFoot');
  at.run(1);
  near(at.place('leftFoot').distanceTo(before), 0, 0.001, 'foot during idle breathing');
  at.avatar.dispose();
});

test('people setting off together can lead with opposite feet', () => {
  const lead = seed => {
    const at = person({ street: false, seed });
    at.velocity.z = -1.6;
    at.run(0.25);
    const offset = at.place('rightFoot').z - at.place('leftFoot').z;
    at.avatar.dispose();
    return offset;
  };
  assert.ok(lead(1) * lead(2) < 0);
});

test('a scaled skin covers a proportionally longer or shorter stride at the same cadence', async () => {
  const { compileAvatar } = await import('../extras/avatar/AvatarDesign.ts');
  const parts = [['rightFoot', '#123abc', 'box', 0, 0, 0, 100, 100, 100]];
  for (const depth of [75, 125]) {
    const regular = person({ street: false }), scaled = person({ street: false });
    scaled.avatar.wear(compileAvatar({ body: 'humanoid', scale: [100, 100, depth], parts }));
    const skin = scaled.avatar.object.children.find(mesh => mesh.isSkinnedMesh);
    const foot = skin.skeleton.getBoneByName('rightFoot');
    regular.tick();
    scaled.tick();
    regular.velocity.z = -1.6;
    scaled.velocity.z = regular.velocity.z * depth / 100;
    for (let i = 0; i < 120; i++) {
      regular.tick();
      scaled.tick();
      const position = skin.localToWorld(foot.getWorldPosition(new THREE.Vector3()));
      near(position.z, regular.place('rightFoot').z * depth / 100, 0.001, 'scaled foot travel');
    }
    regular.avatar.dispose();
    scaled.avatar.dispose();
  }
});

test('an abrupt sprint reversal brakes the limbs and a teleport clears the stride', () => {
  const rate = 144;
  const at = person({ street: false, rate });
  at.velocity.z = -6;
  at.run(1);
  let before = at.joints();
  at.velocity.z = 6;
  at.run(0.5, () => {
    const now = at.joints();
    for (const [index, place] of now.entries()) {
      const speed = place.distanceTo(before[index]) * rate;
      assert.ok(speed < (JOINTS[index] === 'head' ? 4 : 18), `${JOINTS[index]} snapped at ${speed} m/s`);
    }
    before = now;
  });
  at.velocity.setScalar(0);
  at.drive.position.x += 20;
  at.tick();
  for (const name of ['leftFoot', 'rightFoot']) {
    near(at.place(name).y, 0.08, 0.001, 'landed flat');
    near(at.place(name).x, 20, 0.15, 'foot at new position');
  }
  at.avatar.dispose();
});

test('a running jump drives one knee up, then recovers into the stride', () => {
  const at = person({ street: false, rate: 120 });
  at.velocity.z = -3;
  at.run(1);
  at.velocity.y = Math.sqrt(60);
  let difference = 0;
  at.run(1, () => {
    if (at.drive.position.y > 1.4) {
      difference = Math.max(difference, Math.abs(at.place('rightLowerLeg').y - at.place('leftLowerLeg').y));
    }
    at.velocity.y = at.drive.position.y > 0 ? at.velocity.y - 20 / 120 : 0;
  });
  assert.ok(difference > 0.16, 'lead knee at apex');
  at.velocity.z = 0;
  at.run(1);
  for (const name of ['leftFoot', 'rightFoot']) near(at.place(name).y, 0.08, 0.001, 'flat on landing');
  at.avatar.dispose();

  const glide = new Locomotion();
  glide.advance(Infinity, true, 0);
  glide.advance(0.1, true, 0.5, 5);
  assert.equal(glide.jump, 0);
});

test('a distant player steps in the same direction as a live player', async () => {
  const { bakePoses, sampleRows } = await import('../extras/avatar/AvatarBake.ts');
  const { JOINT, measure } = await import('../extras/avatar/AvatarSkeleton.ts');
  const texture = bakePoses();
  const { width, data } = texture.image;
  const joint = JOINT.rightFoot;
  const origin = measure().joints[joint];
  for (const speed of [1.6, 3, 6]) for (const [x, z] of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
    const at = phase => {
      const row = sampleRows(new THREE.Vector3(), 0, phase, speed, false, false, 'humanoid', -z * speed, x * speed);
      const matrix = new THREE.Matrix4().fromArray(data, (row.z === 1 ? row.y : row.x) * width * 4 + joint * 16);
      return origin.clone().applyMatrix4(matrix);
    };
    const step = at(0).sub(at(0.125));
    assert.ok(step.x * x + step.z * z > 0.065, `wrong stance at ${speed} m/s along ${x}, ${z}`);
  }
  texture.dispose();
});

test('one floats on the street and in the air, and is in the air only there', () => {
  for (const [street, above, floating, airborne] of [[true, 0, 1, 0], [false, 0, 0, 0], [true, 1, 1, 1], [false, 1, 1, 1], [false, 0.05, 0, 0]]) {
    const at = new Locomotion();
    at.advance(Infinity, street, above);
    assert.deepEqual([at.floating, at.airborne], [floating, airborne], `street ${street}, ${above} m up`);
  }
});

test('the weights ease at 12 a second at any rate of frames, and arrive', () => {
  for (const rate of [30, 60, 144]) {
    const at = new Locomotion();
    for (let tick = 0; tick < rate / 6; tick += 1) at.advance(1 / rate, false, 2);
    near(at.airborne, 1 - Math.exp(-2), 1e-9, `a sixth of a second at ${rate} frames a second`);
    assert.equal(at.floating, at.airborne);
    for (let tick = 0; tick < rate; tick += 1) at.advance(1 / rate, false, 2);
    assert.equal(at.airborne, 1);
    for (let tick = 0; tick < rate; tick += 1) at.advance(1 / rate, false, 0);
    assert.equal(at.airborne, 0);
  }
});

test('no joint jumps between walking, crouching, jumping, flying and the street', () => {
  const at = person({ street: false, rate: 240 });
  at.run(1);
  let before = at.joints();
  const most = { joint: 0, head: 0 };
  const jump = () => {
    at.velocity.y = Math.sqrt(2 * 20 * 1.5);
    let left = false;
    at.run(1.2, () => {
      left ||= at.drive.position.y > 0;
      at.velocity.y = left && at.drive.position.y === 0 ? 0 : at.velocity.y - 20 / 240;
      look();
    });
  };
  // How fast a joint goes past the feet, in metres a second, and how far the head is from where it is to be.
  const look = () => {
    const now = at.joints();
    for (const [joint, place] of now.entries()) most.joint = Math.max(most.joint, place.distanceTo(before[joint]) * 240);
    before = now;
    const head = now[JOINTS.indexOf('head')];
    most.head = Math.max(most.head, Math.abs(head.y - (at.eye - 0.09)));
  };
  at.velocity.set(0, 0, -2.2);
  at.run(1, look);
  jump();
  at.street = true;
  at.run(1, look);
  jump();
  at.velocity.set(0, 6, -6);
  at.run(1.5, look);
  at.street = false;
  at.velocity.set(0, -6, 0);
  at.run(2, look);
  // The knees of a standing body come forward at once as it goes down: that is no change between two poses.
  at.eye -= 0.48;
  at.run(0.5);
  before = at.joints();
  at.street = true;
  at.run(0.5, look);
  at.street = false;
  at.run(0.5, look);
  assert.ok(most.joint < 15, `a joint went past the feet at ${most.joint} m/s`);
  assert.ok(most.head < 0.08, `the head was ${most.head} m too high or too low`);
});

test('in the air the head stays at the eye, and the shadow stays on the ground and fades', () => {
  const strength = [];
  for (const up of [0, 1, 10]) {
    const at = person({ street: false, y: up });
    at.run(2);
    near(shadow(at).getWorldPosition(new THREE.Vector3()).y, 0.009, 1e-6, `the shadow of somebody ${up} m up`);
    strength.push(shadow(at).userData.strength);
    near(at.place('head').y, up + EYE_HEIGHT - 0.09, 0.02, `the head ${up} m up`);
  }
  assert.equal(strength[0], 1);
  assert.ok(strength[1] > 0.5 && strength[1] < 1, `the shadow 1 m up is ${strength[1]}`);
  assert.equal(strength[2], 0);
});

test('an emote may turn the visible head and neck without turning the camera', () => {
  const at = person({ street: false });
  at.avatar.play(pose => pose.set('neck', 0.3).set('head', 0, 0, 0.4), 1);
  at.run(0.3);
  near(at.avatar.object.getObjectByName('neck').rotation.x, 0.3, 0.001, 'neck');
  near(at.avatar.object.getObjectByName('head').rotation.z, 0.4, 0.001, 'head');
  assert.equal(at.drive.head.rotation.w, 1);
  at.run(1);
  assert.equal(at.avatar.gesturing, false);
  at.avatar.dispose();
});

test('Sit and Lay settle on the ground on streets and indoors without moving the eye', async () => {
  const { defaults } = await import('../extras/avatar/EmoteKit.ts');
  for (const street of [false, true]) for (const clip of [defaults[3], defaults[5]]) {
    const at = person({ street });
    assert.ok(clip.loop && clip.fullBody);
    at.avatar.play((pose, { time }) => clip.animate(pose, time));
    at.run(0.5);
    near(at.place('hips').y, 0.14, 0.025, clip.name);
    near(at.place('head').y, clip.name === 'Sit' ? 0.7 : 0.14, 0.045, clip.name);
    near(at.drive.head.position.y, EYE_HEIGHT, 0.001, 'camera');
    for (const foot of ['leftFoot', 'rightFoot']) {
      near(sole(at, foot)[0].y, 0, 0.025, clip.name + ' heel');
    }
    at.avatar.play(null);
    at.run(0.5);
    assert.ok(at.place('head').y > 1.4);
    at.avatar.dispose();
  }
});
