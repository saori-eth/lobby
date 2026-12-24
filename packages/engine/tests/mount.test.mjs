// Run with node --test packages/engine/tests/mount.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { AXES, DRIVERS, compileMount, unpackMount, MOUNT_BYTES, MOUNT_TRIANGLES } = await import('../extras/avatar/MountDesign.ts');
const { FINISHES, finishOf, kindOf } = await import('../extras/avatar/MountFinish.ts');
const { DRAWN_TRIANGLES } = await import('../extras/avatar/MountShape.ts');
const { calledBy, compileOwn, mountOf, stock } = await import('../extras/avatar/MountStock.ts');
const { KIT, USUAL, aircraft, motorbike, mountText } = await import('../extras/avatar/MountKit.ts');
const { Mount, rearOf, rearedEye } = await import('../extras/avatar/Mount.ts');
const { bend } = await import('../extras/avatar/PoseInterpolation.ts');
const { gearAt, turnsAt } = await import('../extras/avatar/MountSound.ts');
const { DESIGN_BYTES } = await import('../extras/avatar/AvatarDesign.ts');
const { GLOW } = await import('../extras/avatar/AvatarWriter.ts');
const { deviceDraft, newSecret, sign } = await import('../extras/nostr/nostr.ts');

const box = ['body', '#123abc', 'box', 0, 100, 0, 200, 100, 300];

test('what everybody has is told of by its name, and its look is one that anybody could write', () => {
  assert.deepEqual([Object.keys(KIT), USUAL], [['aircraft', 'motorbike'], 'aircraft']);
  for (const [name, { look }] of Object.entries(KIT)) {
    const written = JSON.parse(mountText(look)), made = compileMount(written);
    assert.deepEqual(written, JSON.parse(JSON.stringify(look)));
    assert.deepEqual([compileOwn(written).code, mountOf(name), calledBy(made.code)], [name, stock(name), name]);
    assert.deepEqual([made.wheels.length, made.lamps.length], name === 'motorbike' ? [2, 2] : [0, 8]);
  }
  // Pages of the release before draw their own motorbike by that name, and what they say of theirs is it here.
  assert.deepEqual([calledBy(BEFORE), calledBy('else'), mountOf(BEFORE)], ['motorbike', 'else', stock('motorbike')]);
});

test('every shape goes through its bytes, on both sides', () => {
  const parts = [box, ['body', '#ffffff', 'gem', 100, 0, 0, 50, 50, 50, 'mirror'], ['arm', '#ffffff', 'triangle', 10, 0, 0, 100, 0, 0, 0, 100, 0, 'mirror'],
    ['arm', '#00ff00', 'tube', 0, 0, 0, 0, 300, 0, 40, 0, 5, 'glow'], ['body', '#00ff00', 'oval', 0, 0, 0, 100, 100, 100, 8, 4, 'mirror', 'glow'],
    ['body', '#123abc', 'wheel', 300, 200, 0, 200, 80, 'mirror'], ['arm', '#123abc', 'hull', 100, 0, -300, 100, 100, 200, 0, 300, 50, 50, 'mirror']];
  const made = compileMount({ parts, joints: { arm: [100, 200, 300] }, rider: { joints: { head: [10, 0, 0] } } });
  const other = unpackMount(made.code);
  assert.equal(other.code, made.code);
  assert.deepEqual(other.geometry.attributes.position.array, made.geometry.attributes.position.array);
  assert.equal(made.wheels.length, 2);
});

/** The motorbike as it is packed without its finishes, which is how it was before there were any. */
const BEFORE = 'AQBWGBkFAAEeDRcAEyseAFrCsBhgBYD9yfGpBAn/iiuMlqbVJzro9P8kOE8cHyf07+Q7QU7/IDgpAADG9CANKAAAIT4hE1kBCcb0CQYGAwMGMQIA6+IMAwDtAhAGMQIAA+wSDwAJBiAXoQMAA+sQCQYIBDEEAA/zDgMAGgMYBlkFBwoIIwkRAgIGMAIAUdIeFABRBRYRcAIORcwGGg00/AYW2AASRM4RNPwBAQQwBgBa0QgEAFkEBgMwBwA21hQeADUYGigYAe80CxE0Cw0NCjAFACXUDgoAHhoaDlgBDioQDiFABQMGMAUAUgQYCQBWLBYHMAIAUBQWCgBeVAoGgAgAXlUSBAJYAREoChQ4TAQGCA==';

test('a mount that names no finish is packed as it always was, and one that names some is no longer for it', () => {
  const was = unpackMount(BEFORE);
  assert.deepEqual([was.code, was.triangles, was.bytes], [BEFORE, 1236, 274]);
  const [plain, is] = [[box, box], [box, [...box, 'chrome']]].map((parts) => compileMount({ parts }));
  assert.deepEqual([atob(BEFORE).charCodeAt(0), atob(plain.code).charCodeAt(0), atob(is.code).charCodeAt(0), plain.bytes - is.bytes], [1, 1, 3, 0]);
  // One part is enough, and the others are what their colours make them.
  const one = unpackMount(compileMount({ parts: [box, [...box, 'chrome'], ['body', '#101010', 'box', 0, 0, 0, 90, 90, 90], ['body', '#808890', 'box', 0, 0, 0, 90, 90, 90]] }).code);
  assert.deepEqual(one.pieces.map(({ finish }) => finish), ['paint', 'chrome', 'satin', 'metal']);
});

test('every finish goes through its bytes with every other word, and what is none does not', () => {
  for (const finish of FINISHES) for (const words of [[], ['mirror'], ['glow'], ['glow', 'mirror']]) {
    const made = compileMount({ parts: [[...box.slice(0, 2), 'box', 300, 100, 0, 200, 100, 300, finish, ...words]] }), other = unpackMount(made.code);
    assert.equal(other.code, made.code);
    assert.ok(other.pieces.length === (words.includes('mirror') ? 2 : 1) && other.pieces.every((piece) => piece.finish === finish && piece.glow === words.includes('glow')));
    assert.deepEqual(other.geometry.attributes.surface.array, made.geometry.attributes.surface.array);
    assert.equal(made.geometry.attributes.surface.getX(0), words.includes('glow') ? GLOW : kindOf(finish));
  }
  for (const wrong of [['chrome', 'paint'], ['chrome', 'chrome'], ['Chrome'], ['gold']]) assert.throws(() => compileMount({ parts: [[...box, ...wrong]] }), /one finish of paint/);
  // A number that no finish has, and the fifteenth colour beside the last finish.
  const bytes = atob(compileMount({ parts: [[...box, 'paint']] }).code), at = bytes.length - 7;
  assert.equal(bytes.charCodeAt(at) >> 4, 1);
  assert.equal(unpackMount(btoa(bytes.slice(0, at) + String.fromCharCode((FINISHES.length + 1) << 4) + bytes.slice(at + 1))), undefined);
  const colors = Array.from({ length: 15 }, (_, i) => ['body', `#0000${(i + 16).toString(16)}`, 'gem', 0, 0, 0, 50, 50, 50, FINISHES.at(-1)]);
  assert.equal(unpackMount(compileMount({ parts: colors }).code).pieces[14].dye, 30);
  assert.ok(finishOf(0x15171c) === 'satin' && finishOf(0x8c96a6) === 'metal' && finishOf(0xd5273a) === 'paint' && finishOf(0xffffff) === 'paint');
});

test('nobody is refused for how round a mount is drawn, and what is drawn has a limit all the same', () => {
  // As many as fit of each shape, and the most of it: four wheels, and all else in ovals.
  const most = {
    tube: (i) => [0, 0, 0, 300, 500, 900, 200, 90, 3 + (i % 10)], pipe: () => [0, 0, 0, 300, 500, 900, 60, 200, 3], oval: () => [100, 100, 100, 300, 300, 300, 3, 2],
    hull: () => [50, 0, -600, 200, 200, 90, 90, 600, 90, 90], box: () => [50, 0, 0, 90, 90, 90], gem: () => [50, 0, 0, 90, 90, 90], triangle: () => [50, 0, 0, 90, 90, 90, 0, 90, 300],
  };
  const wheels = Array(2).fill(['body', '#ffffff', 'wheel', 300, 300, 0, 300, 100, 'mirror']);
  for (const [name, numbers] of Object.entries(most)) {
    const parts = [...wheels];
    for (let made; ; parts.push(['body', '#ffffff', name === 'pipe' ? 'tube' : name, ...numbers(parts.length), 'mirror', 'chrome'])) {
      try {
        made = compileMount({ parts });
      } catch {
        parts.pop();
        made = compileMount({ parts });
        const drawn = made.geometry.index.count / 3;
        console.log(name.padEnd(8), parts.length, 'parts', made.bytes, 'bytes', made.triangles, 'counted', drawn, 'drawn');
        assert.ok((made.bytes > MOUNT_BYTES - 14 || made.triangles > MOUNT_TRIANGLES - 100) && drawn <= DRAWN_TRIANGLES, name);
        assert.ok(unpackMount(made.code).code === made.code);
        break;
      }
    }
  }
});

test('what is drawn faces out, stands where its numbers say, and is a number everywhere', () => {
  const parts = [['body', '#d5273a', 'hull', 0, 810, -460, 300, 200, 0, 810, 50, 220, 170], ['body', '#8c96a6', 'tube', 200, 300, 0, 200, 700, 0, 60, 30, 8], ['body', '#8c96a6', 'tube', 0, 300, 0, 0, 700, 100, 30, 60, 4],
    ['body', '#ffffff', 'oval', 0, 0, 0, 300, 200, 100, 8, 4], ['body', '#ffffff', 'box', 0, 0, 0, 300, 200, 100], ['body', '#ffffff', 'gem', 0, 0, 0, 300, 200, 100], ['body', '#ffffff', 'wheel', 0, 300, 0, 300, 100]];
  const sizes = [[0.3, 0.2, 0.51], [0.12, 0.4, 0.12], undefined, [0.3, 0.2, 0.1], [0.3, 0.2, 0.1], [0.3, 0.2, 0.1], [0.1, 0.6, 0.6]];
  for (const [i, part] of parts.entries()) {
    const { geometry } = compileMount({ parts: [part] }), { position, normal } = geometry.attributes, name = part[2];
    for (const { array } of Object.values(geometry.attributes)) assert.ok(array.every(Number.isFinite), name);
    geometry.computeBoundingBox();
    const size = geometry.boundingBox.getSize(new THREE.Vector3()).toArray();
    // A round thing is a little narrower where it has a corner and not a side.
    if (sizes[i]) for (const [k, most] of sizes[i].entries()) assert.ok(size[k] <= most + 1e-6 && size[k] > most * 0.97, `${name}: ${size}`);
    // Every triangle is wound the way its corners face, for only fronts are drawn.
    const [a, b, c, n] = Array.from({ length: 4 }, () => new THREE.Vector3());
    for (let at = 0; at < geometry.index.count; at += 3) {
      const [p, q, r] = [0, 1, 2].map((k) => geometry.index.getX(at + k));
      n.fromBufferAttribute(normal, p).add(b.fromBufferAttribute(normal, q)).add(c.fromBufferAttribute(normal, r));
      a.fromBufferAttribute(position, p);
      b.fromBufferAttribute(position, q).sub(a);
      c.fromBufferAttribute(position, r).sub(a);
      assert.ok(b.cross(c).dot(n) > 0, name);
    }
  }
});

test('people on the same mount share its mesh, which goes with the last of them', () => {
  const code = compileMount({ parts: [box, [...box, 'chrome']] }).code, [one, two] = [unpackMount(code), unpackMount(code)].map((design) => new Mount(design));
  const { geometry } = one.object.children[0];
  assert.equal(two.object.children[0].geometry, geometry);
  assert.equal(unpackMount(code).geometry, geometry);
  let gone = 0;
  geometry.addEventListener('dispose', () => gone++);
  one.dispose();
  assert.equal(gone, 0);
  two.dispose();
  assert.equal(gone, 1);
  assert.notEqual(unpackMount(code).geometry, geometry);
});

test('the largest mount fits a statement beside an avatar of 740 bytes and the longest name, and its name beside any', async () => {
  const mount = 'A'.repeat(Math.ceil(MOUNT_BYTES / 3) * 4);
  const device = sign(newSecret(), deviceDraft('cd'.repeat(32), '\\'.repeat(24)));
  const said = (bytes, mount) => new TextEncoder().encode(JSON.stringify({ ...device, avatar: 'A'.repeat(Math.ceil(bytes / 3) * 4), mount })).length;
  assert.ok(said(740, mount) <= 2048 && said(DESIGN_BYTES, mount) > 2048 && said(DESIGN_BYTES, 'motorbike') <= 2048);

  // What does not fit is told by its name.
  const { ClientAccount } = await import('../systems/ClientAccount.ts');
  let room = 2048, last;
  const account = new ClientAccount({ network: { setAbout(bytes) { return bytes.length <= room && !!(last = JSON.parse(new TextDecoder().decode(bytes) || '{}')); } } });
  account.setMount(mount);
  assert.deepEqual(last, { mount });
  room = 1500;
  account.setAvatar('A'.repeat(1200));
  assert.equal(last.mount, 'motorbike');
  account.setMount(undefined);
  assert.equal(last.mount, undefined);
});

test('what is no mount is refused, and nothing a peer sends throws', () => {
  for (const bad of [null, [], {}, { parts: [] }, { parts: [box], fast: 1 }, { parts: [box], ride: {} }, { parts: [box], moves: [['wheel', 'roll', 'turn', 5]] },
    { parts: [box], rider: { joints: { tail: [0, 0, 0] } } }, { parts: Array(40).fill(box) }, { parts: [[...box, 'shiny']] }]) assert.throws(() => compileMount(bad));
  const bytes = atob(BEFORE);
  for (let length = 0; length < bytes.length; length++) unpackMount(btoa(bytes.slice(0, length)));
  for (let i = 0; i < 1500; i++) {
    const wild = Array.from(bytes);
    wild[i % wild.length] = String.fromCharCode((i * 7919) % 256);
    unpackMount(btoa(wild.join('')));
  }
  for (const none of [undefined, 5, '', '%%%', 'A'.repeat(5000)]) assert.equal(unpackMount(none), undefined);
});

/** The motorbike after `seconds` of going like this: `ahead` and `side` in metres a second, `turning` in radians a second. */
function ridden(seconds, how, mount = new Mount(compileMount(motorbike.look))) {
  for (let t = 0; t < seconds; t += 1 / 60) {
    const { ahead = 0, side = 0, turning = 0, rear = 0 } = how(t);
    mount.rear = rear;
    mount.advance(1 / 60, ahead, side, turning, new THREE.Vector3(side, 0, -ahead));
  }
  mount.place(new THREE.Vector3(), 0, 1);
  return mount;
}

/** How low each wheel comes, front and back. */
const lowest = (mount) => {
  const [skin] = mount.object.children, { position, skinIndex } = mount.design.geometry.attributes;
  const at = new THREE.Vector3(), low = {};
  for (let i = 0; i < position.count; i++) low[skinIndex.getX(i)] = Math.min(low[skinIndex.getX(i)] ?? 9, skin.getVertexPosition(i, at).y);
  return mount.design.wheels.map(({ bone }) => low[bone]);
};

test('its wheels stay on the street however it leans and brakes, and the front one comes up when it is pushed hard', () => {
  for (const [name, how] of Object.entries({
    stands: () => ({}), goes: () => ({ ahead: 15 }), leans: () => ({ ahead: 15, turning: 1.4 }), 'leans over': () => ({ ahead: 15, turning: -2 }),
    slides: () => ({ ahead: 11, side: 9, turning: 1.2 }), brakes: (t) => ({ ahead: 20 - 18 * t }),
  })) for (const low of lowest(ridden(0.8, how))) assert.ok(low > -0.02 && low < 0.06, `${name}: ${low}`);
  const [front, back] = lowest(ridden(0.6, (t) => ({ ahead: 14 * t })));
  assert.ok(front > 0.05 && Math.abs(back) < 0.03, `${front} ${back}`);
});

test('how far its front is up goes with the place of the head, for any mount', () => {
  const looks = { motorbike: motorbike.look, aircraft: aircraft.look, 'no wheels': { parts: [box] }, 'one wheel': { parts: [box, ['body', '#123abc', 'wheel', 0, 300, 100, 300, 80]] } };
  for (const [name, look] of Object.entries(looks)) {
    const design = compileMount(look);
    let off = 0;
    for (let rear = -0.9; rear <= 1.3; rear += 0.02) {
      const [, behind] = rearedEye(design, rear);
      off = Math.max(off, Math.abs(rearOf(design, Math.round(behind * 1000) / 1000) - (Math.abs(rear) < 1e-9 ? 0 : rear)));
    }
    console.log(name.padEnd(9), 'off by at most', ((off * 180) / Math.PI).toFixed(2), '°');
    assert.ok(off < 0.005, `${name}: ${off}`);
    assert.equal(rearOf(design, 0), 0);
    assert.ok(Math.abs(rearedEye(design, 0)[1]) < 1e-9);
  }
  const design = compileMount(motorbike.look);
  for (const wild of [-1e9, 1e9, Infinity, -Infinity]) assert.ok(Math.abs(rearOf(design, wild)) <= 1.4);
});

test('on one wheel the other is off the street, and the one it stands on stays where it was', () => {
  const hub = (mount, i) => new THREE.Vector3().setFromMatrixPosition(mount.object.children[0].skeleton.bones[mount.design.wheels[i].bone].matrixWorld);
  const goes = ridden(1, () => ({ ahead: 12 }));
  for (const [rear, stays, up] of [[0.75, 1, 0], [1.2, 1, 0], [-0.55, 0, 1]]) {
    const one = ridden(1, () => ({ ahead: 12, rear })), low = lowest(one);
    assert.ok(low[stays] > -0.02 && low[stays] < 0.03 && low[up] > 0.4, `${rear}: ${low}`);
    assert.ok(hub(one, stays).distanceTo(hub(goes, stays)) < 0.08, `${rear}: ${hub(one, stays).distanceTo(hub(goes, stays))}`);
  }
  // The springs take it as it lands.
  let least = 0;
  const one = ridden(1, () => ({ ahead: 12, rear: 0.7 }));
  ridden(0.6, (t) => { least = Math.min(least, one.load); return { ahead: 12, rear: Math.max(0, 0.7 - 3 * t) }; }, one);
  assert.ok(least < -0.1 && least > -0.8, `${least}`);
});

test('what others see of a ride follows from how it goes', () => {
  const slides = () => ({ ahead: 11, side: 8 });
  assert.equal(ridden(1, () => ({ ahead: 15 })).slip, 0);
  const one = ridden(0.4, slides);
  assert.ok(one.slip > 0.8 && one.charge > 0.2 && one.kick === 0);
  // A short slide has no kick, and a long one has.
  assert.equal(ridden(0.3, () => ({ ahead: 15 }), one).kick, 0);
  ridden(0.9, slides, one);
  assert.ok(ridden(0.3, () => ({ ahead: 17 }), one).kick > 0.3);
  assert.ok(ridden(1, () => ({})).still > 0.99 && ridden(1, () => ({ ahead: 5 })).still < 0.01);
});

test('an engine goes on in the air whether it goes or stands, faster as it climbs, and idles once it stands on something', () => {
  const look = { parts: [box, ['blade', '#123abc', 'box', 0, 900, 0, 900, 20, 60]], joints: { blade: [0, 900, 0] }, moves: [['blade', 'yaw', 'engine', 90]] };
  const speeds = (how, y) => {
    const mount = new Mount(compileMount(look)), at = new THREE.Vector3(0, y, 0), bone = () => mount.object.children[0].skeleton.bones[1].rotation.y;
    const { climb = 0, ahead = 0 } = how;
    let was = 0, turned = 0;
    // The way it goes up and down is in the way it goes.
    for (let i = 0; i < 180; i++) {
      at.y += climb / 60;
      mount.place(at, 0, 1);
      mount.advance(1 / 60, ahead, 0, 0, new THREE.Vector3(0, climb, -ahead));
      const by = bone() - was;
      was = bone();
      if (i >= 120) turned += Math.abs(by);
    }
    mount.dispose();
    return turned;
  };
  const [hangs, goes, climbs, street] = [speeds({}, 0), speeds({ ahead: 12 }, 5), speeds({ climb: 5 }, 5), speeds({}, 0)];
  console.log('it turns', [hangs, goes, climbs, street].map((by) => by.toFixed(1)).join(' '), 'in a second: standing, going, climbing, on the street');
  assert.ok(goes > street * 1.3 && climbs > goes && street > 0, `${[hangs, goes, climbs, street]}`);
});

test('only what has two wheels leans on a stand, with a foot of its rider on the ground', () => {
  const wheel = (z, x = 0) => ['body', '#123abc', 'wheel', x, 300, z, 300, 80];
  for (const [parts, leans] of [[[box], false], [[box, wheel(0)], false], [[box, wheel(-600), wheel(600)], true], [[box, wheel(-600), wheel(600, 300), wheel(600, -300)], false]]) {
    const mount = new Mount(compileMount({ parts, rider: { seat: [0, 800, 0], feet: ['body', 150, 400, 0] } })), foot = new THREE.Vector3(), up = new THREE.Vector3();
    for (let i = 0; i < 60; i++) {
      mount.advance(1 / 60, 0, 0, 0, new THREE.Vector3());
      mount.place(new THREE.Vector3(), 0, 1);
    }
    mount.object.updateMatrixWorld(true);
    mount.peg(-1, foot);
    mount.object.children[0].skeleton.bones[0].matrixWorld.extractBasis(new THREE.Vector3(), up, new THREE.Vector3());
    assert.deepEqual([Math.abs(up.x) > 0.05, foot.y < 0.15], [leans, leans], `${parts.length - 1} wheels: ${up.x} ${foot.y}`);
    mount.dispose();
  }
});

test('its rider holds on to it, and puts a foot down when it stands', () => {
  const reachable = (mount) => {
    const hand = new THREE.Vector3(), foot = new THREE.Vector3(), turn = new THREE.Quaternion();
    mount.grip(1, hand, turn);
    mount.peg(-1, foot);
    return { hand, foot };
  };
  const stands = reachable(ridden(1, () => ({}))), goes = reachable(ridden(1, () => ({ ahead: 12 })));
  assert.ok(stands.foot.y < 0.1 && stands.foot.x < -0.25 && goes.foot.y > 0.4);
  // A slide turns the bars, and the hands with them.
  assert.ok(reachable(ridden(1, () => ({ ahead: 9, side: 9 }))).hand.distanceTo(goes.hand) > 0.05);
});

test('a rider and their mount go over the land as they are on the plain: turned as a whole, and never bent', async () => {
  const { land } = await import('../extras/world/relief.ts'), { raiseCountry } = await import('../extras/world/land.ts'), { Avatar } = await import('../extras/avatar/Avatar.ts'), { materials } = await import('../extras/avatar/AvatarMaterial.ts');
  const eye = new THREE.Vector3(768, 1.7, 460), { random } = Math;
  /** Where some corners of the mount and the joints of its rider are drawn, after a while of riding at `place`, and what the mount is by then. */
  const drawn = (place, yaw) => {
    // Each trembles in its own time otherwise.
    Math.random = () => 0.5;
    const avatar = new Avatar('ab'.repeat(32), 0), mount = new Mount(compileMount(motorbike.look));
    Math.random = random;
    avatar.ride(mount);
    const input = { position: place, head: { position: place.clone().setY(place.y + 1.3), rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) }, left: null, right: null };
    for (let n = 0; n < 120; n++) avatar.drive(input, 1 / 60, false);
    avatar.object.updateMatrixWorld(true);
    const [skin] = mount.object.children, { position } = mount.design.geometry.attributes, corners = [], joints = [];
    for (let i = 0; i < position.count; i += 97) corners.push(skin.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mount.object.matrixWorld));
    avatar.object.traverse((part) => { if (part.isBone && /hips|spine|chest/.test(part.name)) joints.push(part.getWorldPosition(new THREE.Vector3())); });
    // One number raises all of them.
    const parts = [skin];
    // (Their head stays level, and their limbs reach from there for what they hold.)
    avatar.object.traverse((part) => { if (part.userData.stands !== undefined) parts.push(part); });
    assert.ok(parts.length >= 3 && new Set(parts.map((part) => part.userData.stands)).size === 1, 'they are not raised by one number');
    for (const at of [...corners, ...joints]) at.y += avatar.stands;
    const wheels = mount.design.wheels.map((_, i) => { const at = new THREE.Vector3(); mount.touches(i, at); return at; });
    return { corners, joints, wheels, mount, high: avatar.stands };
  };
  const apart = (places) => places.flatMap((a, i) => places.slice(i + 1).map((b) => a.distanceTo(b)));
  const same = (a, b, by, what) => a.forEach((is, i) => assert.ok(Math.abs(is - b[i]) < by, `${what}: ${is} and ${b[i]}`));
  // Until there is a country there is only the plain.
  assert.equal(land.at(700, 460), 0);
  const plain = drawn(new THREE.Vector3(700, 0, 460), 0.4), [corners, joints] = [apart(plain.corners), apart(plain.joints)];
  assert.ok(Math.abs(plain.mount.object.rotation.x) < 1e-9);
  land.become(raiseCountry());
  do land.follow(eye, () => [], [], 0.2); while (!land.settled);
  // Along a grade, up and down a bank and askew across it, and over the edge of a crossing.
  let steep = 0;
  const [line, bank] = [2, 3, 4].flatMap((n) => [...Array(700).keys()].map((z) => [n * 256, z + 200])).find(([x, z]) => z % 256 > 40 && z % 256 < 216 && Math.abs(land.at(x + 22, z) - land.avenue(true, x / 256, z)) > 3.4);
  for (const [x, z, yaw] of [[line, 600, 0], [line, 600, Math.PI], [line + 18, bank, -Math.PI / 2], [line + 18, bank, Math.PI / 2], [line + 15, bank, 0.7], [line + 19, bank, 0], [line, 512 + 24, 0.2]]) {
    const { mount, high, ...is } = drawn(new THREE.Vector3(x, 0, z), yaw);
    same(apart(is.corners), corners, 1e-4, `corners of the mount at ${x}, ${z}`);
    same(apart(is.joints), joints, 1e-4, `the rider's trunk at ${x}, ${z}`);
    steep = Math.max(steep, Math.abs(mount.object.rotation.x));
    // Both wheels stand on the land.
    for (const [i, at] of is.wheels.entries()) {
      const hub = new THREE.Vector3(0, 0, mount.design.wheels[i].at.z).applyMatrix4(mount.object.matrixWorld);
      assert.ok(Math.abs(hub.y + high - land.at(hub.x, hub.z)) < 0.05, `wheel ${i} at ${x}, ${z}: ${hub.y + high} over ${land.at(hub.x, hub.z)}`);
      assert.ok(Number.isFinite(at.x));
    }
  }
  assert.ok(steep > 0.3, `${steep}`);
  // High over the bank it is as on the plain.
  assert.ok(Math.abs(drawn(new THREE.Vector3(line + 18, 6, bank), Math.PI / 2).mount.object.rotation.x) < 1e-3);
  // And the graphics card raises them by that one number, and by the land itself only what lies on it: their shadow.
  const byOne = (material) => { let found = false; material.vertexNode.traverse((node) => { found ||= node.property === 'stands'; }); return found; };
  assert.deepEqual(['custom', 'body', 'contact'].map((name) => byOne(materials.street[name])), [true, true, false]);
});

test('between two poses a rider goes round the bend, and no farther off the line than the poses allow', () => {
  const pose = (angle, speed = 14, radius = 12) => Float32Array.of(Math.cos(angle) * radius, 0, Math.sin(angle) * radius, -Math.sin(angle) * speed, 0, Math.cos(angle) * speed);
  for (const seconds of [0.125, 0.25, 1]) {
    const [from, to] = [pose(0), pose((14 / 12) * seconds)];
    let straight = 0, bent = 0;
    for (let alpha = 0; alpha <= 1; alpha += 0.05) {
      const truth = pose((14 / 12) * seconds * alpha), at = new THREE.Vector3().fromArray(from).lerp(new THREE.Vector3().fromArray(to), alpha);
      straight = Math.max(straight, at.distanceTo(new THREE.Vector3().fromArray(truth)));
      bent = Math.max(bent, at.add(bend(new THREE.Vector3(), from, to, alpha, seconds)).distanceTo(new THREE.Vector3().fromArray(truth)));
    }
    console.log(seconds, 's between poses, off the way by', straight.toFixed(3), 'm in a line and', bent.toFixed(4), 'm in a bend');
    assert.ok(bent < straight / 10);
  }
  const wild = Float32Array.of(0, 0, 0, 1e4, 0, 1e4);
  assert.ok(bend(new THREE.Vector3(), wild, Float32Array.of(1, 0, 0, 0, 0, 0), 0.5, 1).length() <= 1 / 3 + 1e-9);
  assert.equal(bend(new THREE.Vector3(), pose(0), pose(1), 0, 1).length(), 0);
});

test('the engine goes through its gears without hunting', () => {
  let gear = 0, changes = 0;
  for (let speed = 0; speed <= 21.6; speed += 0.1) {
    const next = gearAt(speed, gear);
    if (next !== gear) changes++;
    gear = next;
    assert.ok(turnsAt(speed, gear) <= 1);
  }
  assert.deepEqual([gear, changes], [2, 2]);
  assert.deepEqual([gearAt(11, 1), gearAt(11, 2), gearAt(3, 2)], [1, 2, 0]);
  assert.ok(turnsAt(21.6, 2) > turnsAt(15, 2) + 0.2, 'all it has sounds higher than its usual speed');
});

test('their own mount is kept beside the one that everybody has, and a look that is no good leaves the last one', async () => {
  const kept = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) } });
  const { ClientMounts } = await import('../systems/ClientMounts.ts');
  const world = { entities: { player: { body: {} } }, stage: { keep() {}, add() {} } };
  const make = () => {
    const mounts = new ClientMounts(world);
    mounts.open = () => ({ step() {}, close() {} });
    return mounts;
  };
  const mounts = make(), read = () => JSON.parse([...kept.values()][0]);
  mounts.choose('own');
  assert.equal(mounts.kind, 'aircraft', 'there is none yet');
  mounts.hear(false);
  assert.deepEqual(read(), { sounds: false, kind: 'aircraft', chosen: false });
  const code = 'function ride() {}', look = JSON.stringify({ parts: [box] });
  mounts.write({ look, code });
  assert.deepEqual([read(), mounts.kind, mounts.code, !mounts.design.wheels.length], [{ sounds: false, kind: 'own', chosen: true, own: { look, code } }, 'own', code, true]);
  mounts.write({ look: '{', code: code + ' ' });
  assert.ok(mounts.lookError && !mounts.design.wheels.length);
  assert.deepEqual(mounts.own, { look, code: code + ' ' });
  mounts.choose('motorbike');
  assert.deepEqual([mounts.code, mounts.lookError, !mounts.design.wheels.length, mounts.own.look], [motorbike.ride, '', false, look]);
  mounts.choose('own');
  assert.ok(!mounts.design.wheels.length);
  // A page that is opened later has it again.
  const later = make();
  later.init();
  assert.deepEqual([later.kind, later.code, !later.design.wheels.length, later.sounds], ['own', code + ' ', true, false]);
  // One file alone goes with the other as it is, and a bad one changes nothing.
  const file = (name, text) => new File([text], name);
  await later.take([file('mount.json', mountText(motorbike.look))]);
  assert.deepEqual([later.code, !later.design.wheels.length], [code + ' ', false]);
  await assert.rejects(later.take([file('mount.json', '{}')]));
  await assert.rejects(later.take([file('mount.txt', '')]), /mount\.json, ride\.js/);
  assert.deepEqual([later.lookError, !later.design.wheels.length], ['', false]);
  later.destroy();
  mounts.destroy();
  delete globalThis.localStorage;
});

test('whoever chose nothing has the aircraft, also where a page of before has kept a motorbike, and whoever chose keeps what they chose', async () => {
  const { ClientMounts } = await import('../systems/ClientMounts.ts');
  const world = { entities: { player: { body: {} } }, stage: { keep() {}, add() {} } }, own = { look: JSON.stringify({ parts: [box] }), code: 'function ride() {}' };
  let kept;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => kept ?? null, setItem: (_, value) => { kept = value; } } });
  /** A page in a browser that has kept this. */
  const opens = (what) => {
    kept = what && JSON.stringify(what);
    const mounts = new ClientMounts(world);
    mounts.open = () => ({ step() {}, close() {} });
    mounts.init();
    return mounts;
  };
  const again = () => opens(JSON.parse(kept));
  for (const before of [undefined, { sounds: true, kind: 'motorbike' }, { sounds: false, kind: 'motorbike' }]) {
    const mounts = opens(before);
    assert.deepEqual([mounts.kind, mounts.design, mounts.code, mounts.sounds], ['aircraft', stock('aircraft'), aircraft.ride, before?.sounds !== false]);
    // What is kept for another reason is no choice either.
    mounts.hear(true);
    assert.equal(again().kind, 'aircraft');
    mounts.choose('motorbike');
    assert.deepEqual([mounts.kind, again().kind, again().design], ['motorbike', 'motorbike', stock('motorbike')]);
    mounts.choose('aircraft');
    assert.equal(again().kind, 'aircraft');
  }
  // Their own is ridden as before. Whoever had one could choose the motorbike, and did.
  assert.deepEqual([opens({ sounds: true, kind: 'own', own }).kind, opens({ sounds: true, kind: 'own', own }).code], ['own', own.code]);
  assert.deepEqual([opens({ sounds: true, kind: 'motorbike', own }).kind, opens({ sounds: true, kind: 'motorbike', own }).own], ['motorbike', own]);
  // One of their own begins with what they ride.
  const file = new File([own.look], 'mount.json'), rides = async (kind) => { const mounts = opens(); mounts.choose(kind); await mounts.take([file]); return mounts.own.code; };
  assert.deepEqual([await rides('aircraft'), await rides('motorbike')], [aircraft.ride, motorbike.ride]);
  delete globalThis.localStorage;
});

test('the guide\'s example is a mount in which nothing is wasted, and it says of everything there is', async () => {
  const { MOUNT_FILE_LIMIT, mountExample, mountGuide, mountGuideAlone, mountStages } = await import('../extras/avatar/MountGuide.ts'), { FORMS, MADE, SECTIONS } = await import('../extras/avatar/MountRecipe.ts'), { PLACES, SIDES } = await import('../extras/paint/Strokes.ts');
  const made = compileMount(JSON.parse(mountExample));
  assert.equal(made.wheels.length, 3);
  // Whoever has no folder is told as much, but for the files that Lobby writes into one.
  for (const text of [mountExample, mountStages]) assert.ok(mountGuide.includes(text) && mountGuideAlone.includes(text));
  assert.ok(!mountGuideAlone.includes('mount-status.txt'));
  assert.deepEqual((await made.model.sheet()).notes, []);
  const fields = ['joints', 'wheels', 'moves', 'lamps', 'rider', 'wear', 'dust', 'parts', 'paint', 'mirror', 'repeat', 'between', 'raise', 'soft', 'strength', 'patchy', 'fade', 'marks', 'every', 'times', 'ribs', 'smooth', 'round', 'bevel', 'cap', 'open', 'straight', 'section'];
  for (const word of [...FORMS, ...SIDES, ...PLACES.slice(1), ...fields, ...SECTIONS]) assert.ok(mountGuide.includes(`"${word}"`), word);
  for (const word of [...MADE, ...AXES, ...DRIVERS, 'mount-status.txt']) assert.ok(mountGuide.includes(word), word);
  // As whoever begins with it finds it in their folder, and with every number on a line of its own.
  for (const text of [...Object.values(KIT).flatMap(({ look }) => [mountText(look), JSON.stringify(look, null, 1)]), mountGuide]) assert.ok(text.length < MOUNT_FILE_LIMIT, `${text.length}`);
});

test('what a mount leaves behind while nothing is drawn is uploaded with the next picture, however long that was', async () => {
  const { MountEffects } = await import('../extras/avatar/MountEffects.ts');
  const effects = new MountEffects(), mount = new Mount(compileMount(motorbike.look)), eye = new THREE.Vector3(0, 2, 5);
  const [strips] = effects.object.children, { data } = strips.geometry.attributes.strip0;
  const uploaded = new Float32Array(data.array.length);
  const upload = () => {
    for (const { start, count } of data.updateRanges) uploaded.set(data.array.subarray(start, start + count), start);
    data.clearUpdateRanges();
  };
  const go = (ticks) => {
    for (let i = 0; i < ticks; i++) {
      mount.slip = 1;
      mount.object.position.z -= 0.5;
      mount.object.updateMatrixWorld(true);
      effects.update([mount], eye, 0.05);
    }
  };
  for (const ticks of [3, 10, 400]) {
    go(ticks);
    assert.ok(data.updateRanges.length <= 33, `${data.updateRanges.length} ranges wait`);
    upload();
    assert.deepEqual(uploaded, data.array);
  }
  assert.ok(uploaded.some(Boolean));
});

test('two tail lamps leave two streaks, and not one that goes to and fro between them', async () => {
  const { MountEffects } = await import('../extras/avatar/MountEffects.ts');
  const design = compileMount({ parts: [{ color: '#335577', box: [0, 500, 0, 400, 360, 1000] }], lamps: [['body', 200, 600, 900, '#ff8a2c', 200], ['body', -200, 600, 900, '#ff8a2c', 200]] });
  const effects = new MountEffects(), mount = new Mount(design), eye = new THREE.Vector3(0, 2, 5);
  mount.forward = 18;
  for (let i = 0; i < 12; i++) {
    mount.object.position.z -= 0.6;
    mount.object.updateMatrixWorld(true);
    effects.update([mount], eye, 1 / 30);
  }
  // The third draw has only those that hang in the air. Each goes from its first three numbers to its fifth to seventh.
  const { array } = effects.object.children[2].geometry.attributes.strip0.data, streaks = [];
  for (let i = 0; i < array.length; i += 16) if (array[i + 12] === 3) streaks.push([array[i], array[i + 4]]);
  assert.ok(streaks.length >= 20, `${streaks.length}`);
  for (const [from, to] of streaks) assert.ok(Math.abs(from - to) < 1e-6 && Math.abs(Math.abs(from) - 0.2) < 1e-6, `${from} ${to}`);
});
