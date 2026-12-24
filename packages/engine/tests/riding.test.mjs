// Run with node --test packages/engine/tests/riding.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';
import { openRide } from './ride-link.mjs';

globalThis.location = { search: '' };
const { Riding, FASTEST } = await import('../extras/world/Riding.ts');
const { aircraft, motorbike } = await import('../extras/avatar/MountKit.ts');

const DEG = 180 / Math.PI;
const near = (is, should, what) => assert.ok(Math.abs(is - should) < 1e-3, `${is}, not ${should}: ${what ?? ''}`);
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Somebody on the motorbike in the open, on the ground or `y` metres up: what they ask for, and where its code takes them. */
async function rider({ y = 0, late = 0, code = motorbike.ride } = {}) {
  const riding = new Riding();
  const one = { riding, failed: '' };
  riding.onfail = (text) => (one.failed = text);
  riding.use(code, (text, heard) => openRide(text, heard, late));
  await Promise.resolve();
  const body = { velocity: new THREE.Vector3(), at: new THREE.Vector3(0, y, 0), yaw: 0, pitch: 0, grounded: y === 0, flying: false, under(far) { return Math.min(far, body.at.y); }, toggleFlying(value) { body.flying = value; } };
  riding.mount(0);
  one.body = body;
  one.run = (seconds, { throttle = 0, steer = 0, lift = 0, boost = 0, crouch = false, keys = [], wall } = {}, each) => {
    for (let i = 0; i < Math.round(seconds * 50); i += 1) {
      riding.press(keys);
      riding.step(1 / 50, { x: steer, z: -throttle, lift, boost, crouch }, body);
      const { velocity, at } = body;
      if (!body.flying) velocity.y -= 20 / 50;
      at.addScaledVector(velocity, 1 / 50);
      if (at.y <= 0) { at.y = 0; velocity.y = Math.max(0, velocity.y); }
      body.grounded = !body.flying && at.y === 0;
      if (wall !== undefined && at.z < wall) { at.z = wall; velocity.z = 0; riding.met(new THREE.Vector3(0, 0, 1)); }
      riding.interpolate(1, body);
      each?.();
    }
    return one;
  };
  one.speed = () => Math.hypot(body.velocity.x, body.velocity.z);
  /** How far its front is turned from the way it goes, in degrees to the left. */
  one.turned = () => wrap(riding.heading - Math.atan2(-body.velocity.x, -body.velocity.z)) * DEG;
  return one;
}

test('the keys to the sides turn it as it goes, and never move it sideways', async () => {
  const still = (await rider()).run(1, { steer: 1 });
  assert.deepEqual([Math.hypot(still.body.at.x, still.body.at.z), still.riding.heading], [0, 0]);
  const going = (await rider()).run(2, { throttle: 1 });
  assert.ok(Math.abs(going.body.at.x) < 1e-6 && going.body.at.z < -15);
  let slips = 0;
  going.run(1, { throttle: 1, steer: 1 }, () => (slips = Math.max(slips, Math.abs(going.turned()))));
  assert.ok(going.riding.heading < -1 && going.body.velocity.x > 8 && slips < 16, `${going.riding.heading} ${slips}`);
  assert.ok(Math.abs(going.body.yaw - going.riding.heading) < 0.05, 'the look goes round with it');
  console.log('slips', slips.toFixed(0), '° in a plain turn');
  const { heading } = going.riding;
  going.run(1.5, { throttle: 1 });
  assert.ok(Math.abs(going.riding.heading - heading) < 0.35 && Math.abs(going.turned()) < 2, 'it goes where it points');
});

test('the mouse turns the look at once, and the bike comes after it', async () => {
  const one = (await rider()).run(1, { throttle: 1 });
  one.body.yaw += Math.PI / 2;
  one.run(1 / 50, { throttle: 1 });
  assert.ok(one.riding.heading < 0.2 && Math.abs(one.body.yaw - Math.PI / 2) < 1e-9);
  one.run(2.5, { throttle: 1 });
  assert.ok(Math.abs(one.riding.heading - Math.PI / 2) < 0.05);
  assert.ok(Math.abs(one.body.yaw - Math.PI / 2) < 1e-6);
});

test('it is off quickly, has more to give, turns wider the faster it goes, and stops', async () => {
  const one = (await rider()).run(1, { throttle: 1 });
  const second = one.speed();
  const usual = one.run(3, { throttle: 1 }).speed();
  const round = (seconds, keys) => {
    const { heading } = one.riding;
    one.run(seconds, keys);
    return one.speed() / Math.abs((one.riding.heading - heading) / seconds);
  };
  one.run(0.5, { throttle: 1, steer: 1 });
  const bend = round(1, { throttle: 1, steer: 1 });
  const fast = one.run(3, { throttle: 1, boost: 1 }).speed();
  one.run(0.5, { throttle: 1, boost: 1, steer: 1 });
  const wide = round(1, { throttle: 1, boost: 1, steer: 1 });
  const from = one.body.at.clone();
  one.run(3, { throttle: -1 }, () => { if (one.speed() > 3) from.copy(one.body.at); });
  assert.ok(Math.abs(one.speed() - 2.5) < 0.05, 'and then backs up slowly');
  console.log('after 1 s', second.toFixed(1), 'usual', usual.toFixed(1), 'at most', fast.toFixed(1), 'm/s; goes round', bend.toFixed(1), 'and', wide.toFixed(1), 'm');
  assert.ok(second > 10 && Math.abs(usual - 15) < 0.1 && fast > 21.4 && bend < 12 && wide > bend * 1.5);
  one.run(4);
  assert.equal(one.speed(), 0);
});

test('a drift is held to the side it begins on, is steered within, and is let go of with a kick if it was long', async () => {
  const drifts = {};
  for (const [name, steer] of [['tight', -1], ['held', 0], ['wide', 1]]) {
    const one = (await rider()).run(3, { throttle: 1 });
    one.run(0.5, { throttle: 1, steer: -1, crouch: true });
    const way = () => Math.atan2(-one.body.velocity.x, -one.body.velocity.z);
    one.run(0.7, { throttle: 1, steer, crouch: true });
    const was = way(), kept = one.turned();
    one.run(0.8, { throttle: 1, steer, crouch: true });
    drifts[name] = { angle: one.turned(), round: (wrap(way() - was) * DEG) / 0.8, speed: one.speed() };
    console.log(name.padEnd(5), 'turned away', one.turned().toFixed(0), '°, comes round', drifts[name].round.toFixed(0), '°/s at', one.speed().toFixed(1), 'm/s');
    assert.ok(Math.abs(one.turned() - kept) < 4 && one.speed() > 11 && one.speed() < 15.1, name);
    let most = 0;
    one.run(1.5, { throttle: 1 }, () => (most = Math.max(most, one.speed())));
    assert.ok(most > 18 && Math.abs(one.turned()) < 3, `${name}: kicked to ${most}, ${one.turned()}`);
  }
  assert.ok(drifts.tight.round > drifts.held.round * 1.25 && drifts.held.round > drifts.wide.round * 1.25 && drifts.wide.round > 15);
  assert.ok(drifts.wide.angle > 10 && drifts.tight.angle < 65);
  const short = (await rider()).run(3, { throttle: 1 }).run(0.4, { throttle: 1, steer: -1, crouch: true });
  let most = 0;
  short.run(1, { throttle: 1 }, () => (most = Math.max(most, short.speed())));
  assert.ok(most < 15.5, `${most}`);
});

test('the front comes up as it is pulled, stays up while it is held, and falls when it is let go of', async () => {
  const pulls = { space: [{ throttle: 1, lift: 1 }, 42], 'pulled back': [{ keys: ['KeyW', 'KeyS'] }, 42], 'all it has': [{ throttle: 1, lift: 1, boost: 1 }, 52] };
  for (const [name, [keys, angle]] of Object.entries(pulls)) {
    const one = (await rider()).run(2, { throttle: 1 });
    assert.equal(one.riding.rear, 0);
    let soon;
    one.run(1.5, keys, () => (soon ??= one.riding.rear * DEG > angle * 0.8 ? one.body.at.z : undefined));
    const before = one.speed();
    one.run(1, { ...keys, steer: 0.5 });
    assert.ok(soon !== undefined && Math.abs(one.riding.rear * DEG - angle) < 2 && one.speed() > before - 1, `${name}: ${one.riding.rear * DEG} at ${one.speed()}`);
    assert.ok(Math.abs(one.riding.heading) > 0.1 && one.body.at.y === 0, 'it is steered on one wheel, and pushed along the street');
    let steps = 0, most = 0;
    one.run(1, { throttle: 1 }, () => { if (one.riding.rear > 0) steps += 1; most = Math.max(most, -one.riding.rear); });
    console.log(name.padEnd(11), 'up', angle, '°, down again after', (steps / 50).toFixed(2), 's');
    assert.ok(steps > 10 && steps < 40 && most === 0 && one.riding.rear === 0);
  }
  // In a turn the same key drifts, and without the throttle it does nothing.
  const turns = (await rider()).run(2, { throttle: 1 }).run(1, { throttle: 1, steer: 1, lift: 1 });
  assert.ok(turns.riding.rear * DEG < 12 && Math.abs(turns.turned()) > 20);
  assert.equal((await rider()).run(2, { throttle: 1 }).run(0.5, { lift: 1 }).riding.rear, 0);
});

test('on the brake it stands on its front wheel, and is down again before it has stopped', async () => {
  const one = (await rider()).run(3, { throttle: 1 });
  let most = 0, last = 0;
  one.run(2, { throttle: -1, lift: 1 }, () => { most = Math.min(most, one.riding.rear * DEG); if (one.riding.rear < 0) last = one.speed(); });
  console.log('back wheel up', -most.toFixed(0), '°, down again at', last.toFixed(1), 'm/s');
  assert.ok(most < -24 && most > -40 && one.riding.rear === 0);
  const plain = (await rider()).run(3, { throttle: 1 });
  plain.run(1, { throttle: -1 }, () => assert.equal(plain.riding.rear, 0));
});

test('no code turns it over', async () => {
  const one = (await rider({ code: 'function ride(me, keys, dt) { me.pitch += 9; }' })).run(1);
  assert.ok(one.riding.rear < 1.4);
});

test('code of its own can fly, and look up and down', async () => {
  const one = await rider({ y: 20, code: 'function ride(me, keys, dt) { me.fly = true; me.velocity.y = keys.up ? 5 : 0; me.look.pitch = 0.3; }' });
  one.run(1).run(1, { lift: 1 });
  assert.ok(Math.abs(one.body.at.y - 25) < 0.2 && Math.abs(one.body.pitch - 0.3) < 1e-9);
});

test('code that flies is told how far down the street is, and comes down on it by that', async () => {
  const code = 'let down = false; function ride(me, keys) { down ||= keys.down; me.fly = !down || me.over > 0.05; me.velocity.y = down ? -clamp(me.over, 0.3, 4) : 0; me.look.pitch = me.over / 20; }';
  const one = await rider({ y: 20, code });
  one.run(0.2);
  near(one.body.pitch, 12 / 20, 'it is told of 12 m at most');
  one.body.at.y = 5;
  one.run(0.1);
  near(one.body.pitch, 5 / 20);
  let last = 0;
  one.run(6, { crouch: true }, () => { if (one.body.at.y) last = one.body.velocity.y; });
  assert.ok(one.body.grounded && !one.body.flying && last > -0.8, `it lands at ${-last} m/s`);
  // On the street nothing is under it, and nobody asks.
  one.body.under = () => assert.fail('it stands');
  one.run(0.2);
  assert.equal(one.failed, '');
});

test('answers that come late change where one gets to by little, and nothing swings', async () => {
  const [soon, late] = [await rider(), await rider({ late: 3 })];
  for (const one of [soon, late]) one.run(3, { throttle: 1 }).run(2, { throttle: 1, steer: 0.3 }).run(3, { throttle: 1, wall: one.body.at.z - 5 });
  assert.ok(Math.abs(soon.riding.heading - late.riding.heading) < 0.15);
  for (const one of [soon, late]) {
    one.run(4);
    assert.equal(one.speed(), 0);
  }
});

test('a wall stops it, and the code hears which way is out', async () => {
  const one = await rider({ code: `let hit = 0;
function ride(me, keys, dt) { if (me.wall) { hit += 1; if (hit === 1) me.velocity.z = 6 * me.wall.z; } else if (!hit) me.velocity.z = -10; }` });
  one.run(1, { wall: -3 });
  assert.ok(one.body.velocity.z === 6 && one.body.at.z > -3, `${one.body.velocity.z}`);
});

test('no code goes faster than the street allows, and coming out of a block none runs across the lane', async () => {
  const code = 'function ride(me) { me.velocity.z = -500; me.velocity.y = 900; }';
  const one = (await rider({ code })).run(1);
  assert.ok(one.speed() <= FASTEST + 1e-9 && one.body.velocity.y <= FASTEST);
  const out = await rider();
  out.riding.mount(0, true);
  out.body.velocity.z = -6;
  out.run(0.5, { throttle: 1, boost: 1 }).run(2);
  assert.ok(out.body.at.z > -6 && out.speed() < 0.1, `ends ${-out.body.at.z} m on`);
});

test('code that is wrong says so with its line, and stops', async () => {
  const bad = {
    'function ride(me {': /^SyntaxError/, 'let a = 1;': /Write a function ride/, 'function ride(me) {\n\n  me.nothing.x = 1;\n}': /^TypeError.*\(line 3\)$/,
    'function ride(me) { me.heading = NaN; }': /^heading is no longer a number/, 'function ride() { throw { get message() { throw 1; } }; }': /./, 'throw 5;\nfunction ride() {}': /^5/,
  };
  for (const [code, why] of Object.entries(bad)) {
    const one = (await rider({ code })).run(0.1);
    assert.match(one.failed, why, code);
    assert.equal(one.riding.ready, false);
  }
  // What the kit names, a ride may name for itself.
  const own = (await rider({ code: 'const clamp = 3, grip = 4;\nfunction ride(me) { me.velocity.x = clamp + grip; }' })).run(0.1);
  assert.deepEqual([own.failed, own.body.velocity.x], ['', 7]);
});

test('a key pressed shorter than a step is heard once', async () => {
  const one = await rider({ code: "function ride(me, keys) { if (keys.pressed('KeyE')) me.velocity.x += 1; }" });
  one.riding.press(['KeyE']);
  one.run(0.1).run(0.5, { keys: ['KeyE'] });
  assert.equal(one.body.velocity.x, 2);
  // A slow page has several steps in a tick, and a key that is down is down in all of them.
  const slow = await rider({ code: "function ride(me, keys) { if (keys.held('KeyE')) me.velocity.x += 1; }" });
  slow.riding.press(['KeyE']);
  for (let i = 0; i < 4; i += 1) slow.riding.step(1 / 50, { x: 0, z: 0, lift: 0, boost: 0, crouch: false }, slow.body);
  slow.run(0.1);
  assert.equal(slow.body.velocity.x, 4);
});

/** Somebody who has just got on the aircraft, on the street or `y` metres up. */
const flier = async (options) => {
  const one = await rider({ code: aircraft.ride, ...options });
  if (!options?.y) one.run(0.1);
  one.nose = () => one.riding.rear * DEG;
  return one;
};

test('the aircraft tips before it goes, is fast in seconds and level in one, and glides to a halt when it is let go of', async () => {
  const one = (await flier()).run(2, { lift: 1 });
  one.run(1);
  let first;
  one.run(3, { throttle: 1 }, () => { first ??= one.nose() < -4 ? one.speed() : undefined; });
  assert.ok(first < 0.5, `it goes ${first} m/s by the time its nose is down`);
  const cruise = one.speed(), fast = one.run(4, { throttle: 1, boost: 1 }).speed();
  assert.ok(cruise > 11 && cruise < 14 && fast > 19.5 && fast < 22.5, `${cruise} ${fast}`);
  one.run(1);
  assert.ok(Math.abs(one.nose()) < 2 && one.speed() > 3, `level after a second: ${one.nose()}`);
  let turned = 0, was = one.speed();
  one.run(5, {}, () => { turned = Math.max(turned, one.speed() - was); was = one.speed(); });
  console.log('cruises at', cruise.toFixed(1), 'and at most', fast.toFixed(1), 'm/s');
  assert.ok(one.speed() < 0.2 && turned < 0.02, `it stands: ${one.speed()}`);
  // It brakes sooner than it glides, and then backs up slowly.
  const other = (await flier()).run(4, { throttle: 1 }).run(1.9, { throttle: -1 });
  assert.ok(other.body.velocity.z > -0.5, `${other.body.velocity.z}`);
  assert.ok(other.run(3, { throttle: -1 }).body.velocity.z > 3 && other.speed() < 5.5);
});

test('the aircraft holds its height by itself, climbs and comes down by the keys and the look, and lands softly', async () => {
  const one = (await flier()).run(2, { lift: 1 });
  one.run(1.5);
  const { y } = one.body.at;
  one.run(6);
  assert.ok(y > 8 && Math.abs(one.body.at.y - y) < 0.15, `${y} ${one.body.at.y}`);
  one.run(4, { throttle: 1 });
  assert.ok(Math.abs(one.body.at.y - y) < 0.3, 'nor does it sink as it goes');
  one.body.pitch = -0.7;
  const high = one.body.at.y;
  one.run(1, { throttle: 1 });
  assert.ok(one.body.at.y < high - 1.5, 'it goes down where they look');
  one.body.pitch = 0;
  let touch, falls = 0;
  one.run(8, { crouch: true }, () => { if (one.body.at.y === 0) touch ??= falls; falls = one.body.velocity.y; });
  console.log('lands at', (-touch).toFixed(2), 'm/s');
  assert.ok(one.body.grounded && !one.body.flying && touch > -0.8 && touch < 0, `${touch}`);
});

test('whoever gets on the aircraft in the air is caught, the tap that got them on lifts nobody, and a W or a Space that is held does', async () => {
  const falls = await flier({ y: 30 });
  falls.body.velocity.y = -15;
  falls.run(3);
  assert.ok(falls.body.at.y > 15 && Math.abs(falls.body.velocity.y) < 0.2, `${falls.body.at.y}`);
  const jumped = (await flier({ y: 0.9 })).run(0.3, { lift: 1 });
  jumped.run(4);
  assert.ok(jumped.body.grounded, `it comes down with them: ${jumped.body.at.y}`);
  assert.ok((await rider({ code: aircraft.ride })).run(1.5, { throttle: 1 }).body.at.y > 1);
  // So does a Space that goes on being held.
  const held = (await rider({ code: aircraft.ride })).run(0.35, { lift: 1 });
  assert.ok(held.body.at.y < 0.01, `up at once: ${held.body.at.y}`);
  assert.ok(held.run(1.5, { lift: 1 }).body.at.y > 3, `${held.body.at.y}`);
});

test('answers that come late do not swing the aircraft either', async () => {
  const [sharp, slow] = await Promise.all([0, 3].map((late) => flier({ late })));
  for (const one of [sharp, slow]) one.run(2, { lift: 1 }).run(3, { throttle: 1, steer: 0.5 }).run(1);
  let turns = 0, was = 0, nose = slow.nose();
  slow.run(3, {}, () => { const by = slow.nose() - nose; nose = slow.nose(); if (Math.abs(by) > 0.02) { if (was * by < 0) turns += 1; was = by; } });
  console.log('late answers put it', sharp.body.at.distanceTo(slow.body.at).toFixed(1), 'm elsewhere, and its nose turns round', turns, 'times as it comes to a halt');
  assert.ok(turns <= 2 && Math.abs(nose) < 1.5 && !slow.failed, `${turns} ${nose}`);
});
