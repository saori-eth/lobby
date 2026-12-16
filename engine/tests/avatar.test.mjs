// How an avatar goes between its feet and the air (../avatar/locomotion.ts and ../avatar/avatar.ts), without
// a renderer: what is looked at is the skeleton, which the ghost and the humanoid share. Run it with
// `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three';

import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { Locomotion } = await import('../avatar/locomotion.ts');
const { Avatar } = await import('../avatar/avatar.ts');
const { EYE_HEIGHT, JOINTS } = await import('../avatar/skeleton.ts');

const near = (found, expected, by, said) => assert.ok(Math.abs(found - expected) <= by, `${said}: ${found}, not ${expected}`);

/** An avatar, and the person it is driven by: `tick` moves them by their velocity and draws one frame. */
function person({ street, y = 0, eye = EYE_HEIGHT, rate = 60 }) {
  const avatar = new Avatar(0xff8800, 0.5);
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

test('the wake of the ghost is drawn out by a climb and gathered by a fall, and stays below the head', () => {
  const end = (speed) => {
    const at = person({ street: true, y: 100 });
    at.velocity.y = speed;
    at.run(3);
    return at.avatar.object.getObjectByName('spirit particles').userData.farWake.y;
  };
  const [falling, still, climbing] = [-30, 0, 21.6].map(end);
  assert.ok(climbing < still && still < falling && falling < -0.5, `${climbing}, ${still} and ${falling} m from the head`);
});
