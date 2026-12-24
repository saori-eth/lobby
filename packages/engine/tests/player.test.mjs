// What the person asks for (../systems/ClientControls.ts), what becomes of it and where the camera is
// (../entities/PlayerLocal.ts), with their body among blocks (../extras/world/PlayerBody.ts, ../systems/ClientPhysics.ts) and
// the picture going from the street to the inside of one (../systems/ClientInteriors.ts). The page is played by a
// few objects that hear events, and the inside of a block by one that draws nothing. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

class Element extends EventTarget {
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  attributes = new Map();
  style = {};
  isContentEditable = false;
  field = false;
  matches() { return this.field; }
  setPointerCapture() {}
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  /** Where the stick is drawn: its middle at 100,100. */
  getBoundingClientRect() { return { left: 40, top: 40, width: 120, height: 120 }; }
}
globalThis.location = { search: '' };
globalThis.HTMLElement = Element;
let clock = 0;
performance.now = () => clock;

const { BLOCK_GAP_M: LANE_M } = await import('../extras/block/BlockPlace.ts');
const { ClientControls } = await import('../systems/ClientControls.ts');
const { ClientEntities } = await import('../systems/ClientEntities.ts');
const { ClientInteriors } = await import('../systems/ClientInteriors.ts');
const { ClientPhysics, Layers } = await import('../systems/ClientPhysics.ts');
const { Program } = await import('../entities/Program.ts');
const { ClientMounts } = await import('../systems/ClientMounts.ts');
const { openRide } = await import('./ride-link.mjs');
const { aircraft, motorbike, mountText } = await import('../extras/avatar/MountKit.ts');
const { rearedEye, riderEye } = await import('../extras/avatar/Mount.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');
const { land } = await import('../extras/world/relief.ts');
const { raiseCountry, spread } = await import('../extras/world/land.ts');

const at = (x, y, z) => new THREE.Vector3(x, y, z);
/** How far PhysX's single floats and the thin sides of a block leave a place from the one worked out, in metres. */
const MM = 3e-3;
const near = (found, expected, within, said = 'a number') => assert.ok(Math.abs(found - expected) <= within, `${said}: ${found}, not ${expected}`);
const say = (to, type, given) => {
  const event = Object.assign(new Event(type, { cancelable: true }), given);
  to.dispatchEvent(event);
  return event;
};

/** A ride that flies, level and loose: up with Space and down with C. */
const FLIES = `function ride(me, keys, dt) {
  me.fly = true;
  steer(rad(130) * Math.min(1, 9 / me.speed));
  drive({ speed: 9, boost: 18, push: 10, coast: 3, brake: 12 });
  grip(1.6);
  me.velocity.y = damp(me.velocity.y, (keys.up - keys.down) * 7, 5, dt);
}`;

/** One that goes where its rider looks, up and down too. */
const DIVES = `function ride(me, keys, dt) {
  me.fly = true;
  me.heading = me.look.yaw;
  const speed = keys.y * lerp(9, 18, keys.boost), flat = Math.cos(me.look.pitch) * speed;
  me.velocity.x = damp(me.velocity.x, -Math.sin(me.heading) * flat, 8, dt);
  me.velocity.y = damp(me.velocity.y, Math.sin(me.look.pitch) * speed, 8, dt);
  me.velocity.z = damp(me.velocity.z, -Math.cos(me.heading) * flat, 8, dt);
}`;

/** A page with these blocks nearby, and the person at 0,0, whose mount goes by `ride`. */
async function page(blocks = [], ride = FLIES) {
  const [canvas, stick, jump, button, emote] = Array.from({ length: 5 }, () => new Element());
  const parts = { stick, jump, view: button, 'emote-pad': emote };
  const window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false }) });
  const document = Object.assign(new EventTarget(), { body: new Element(), activeElement: null, pointerLockElement: null, hidden: false, hasFocus: () => true, getElementById: (id) => parts[id] ?? null });
  Object.assign(globalThis, { window, document });
  const rig = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 2000);
  rig.add(camera);
  const hot = new Set();
  const world = {
    time: 0,
    fixedDelta: 1 / 50,
    setHot: (item, on) => void (on ? hot.add(item) : hot.delete(item)),
    graphics: {
      rig, camera, view: camera.clone(), pixelRatio: 1, on() {},
      renderer: { domElement: canvas, shadowMap: {}, getPixelRatio: () => 1, getRenderTarget: () => null, getClearColor: (color) => color, getClearAlpha: () => 1 },
    },
    network: { on() {}, unlinked: () => false, setPose(pose) { world.pose = pose.slice(); } },
    content: { list: () => [] },
    programs: { loading: ({ loading }) => !!loading, closed: ({ closed }) => (closed ? 'It is closed' : null), knows: () => false },
  };
  world.physics = new ClientPhysics(world);
  world.controls = new ClientControls(world);
  world.stage = new ClientStage(world);
  world.entities = new ClientEntities(world);
  for (const one of blocks) world.entities.blocks.set(one.host, one);
  world.interiors = new ClientInteriors(world);
  await world.physics.init({});
  world.controls.init({});
  world.entities.init({});
  world.interiors.start();
  world.account = { setMount(code) { world.told = code; } };
  world.personFiles = { set() {} };
  world.mounts = new ClientMounts(world);
  world.mounts.open = openRide;
  // It has loaded.
  world.mounts.write({ look: mountText(motorbike.look), code: ride });
  await new Promise((done) => setTimeout(done, 2));
  const { controls, entities: { player }, interiors } = world;
  player.identify('ab'.repeat(32));
  const key = (type) => (code, given = {}) => say(window, type, { code, key: code, repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...given });
  let owed = 0;
  /**
   * Goes on for `seconds` at `rate` ticks a second, with the fixed steps of the world (../World.ts) that come due
   * in each. `meanwhile` is whoever moves the rig after the player has.
   */
  const run = (seconds, { rate = 60, each, meanwhile } = {}) => {
    const { physics, fixedDelta } = world;
    for (let tick = 0; tick < Math.round(seconds * rate); tick += 1) {
      const delta = 1 / rate;
      clock += 1000 * delta;
      world.time += delta;
      owed += delta;
      physics.preFixedUpdate(owed >= fixedDelta - 1e-9);
      controls.preFixedUpdate();
      for (; owed >= fixedDelta - 1e-9; owed -= fixedDelta) {
        for (const item of hot) item.fixedUpdate?.(fixedDelta);
        physics.fixedUpdate(fixedDelta);
      }
      physics.preUpdate(Math.max(0, owed) / fixedDelta);
      physics.update(delta);
      player.update(delta);
      world.mounts.update(delta);
      interiors.update(delta);
      meanwhile?.(delta);
      rig.updateMatrixWorld(true);
      player.postUpdate(delta);
      controls.lateUpdate(delta);
      player.lateUpdate();
      player.postLateUpdate(delta);
      interiors.postLateUpdate(delta);
      each?.();
    }
  };
  const finger = (type, pointerId, x, y, to = canvas) => say(to, type, { pointerId, pointerType: 'touch', clientX: x, clientY: y });
  return {
    world, canvas, emote, jump, button, controls, player, body: player.body, view: world.graphics.view, window, document, run, finger,
    down: key('keydown'), up: key('keyup'),
    /** Gives a block an inside that is ready, and what it is: `flies` and `asks` are its program's to say. */
    async furnish(block) {
      const [scene, people, known] = [new THREE.Scene(), new THREE.Group(), new THREE.Group()];
      scene.add(people.add(known));
      const inside = { scene, people, known, solids: new Map(), solidsVersion: 0, pushed: () => null, flies: true, walls: false, doors: [], leaves: null, asks: null, entered: 0, leaving() { const door = inside.leaves; inside.leaves = null; return door; }, update() {}, render() {}, resize() {}, enter() { inside.entered += 1; }, leave() {}, give(given) { inside.given = given; }, asked: () => inside.asks, silent: () => false, dispose() {} };
      const program = new Program(world, block.host);
      world.entities.programs.set(block.host, program);
      interiors.hold(program, block.owner, { create: async () => inside, stop() {} });
      while (interiors.state(block.host) === 'starting') await null;
      return inside;
    },
    /** Where the camera is, seen from the person: to their right, up, and behind them. */
    seen: () => world.graphics.view.position.clone().sub(player.body.position).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -player.body.yaw),
    /** Whether the person sees themselves: their avatar is in the scene that is drawn, with nothing above it hidden. */
    shown() {
      let part = player.avatar.object;
      for (; part.parent; part = part.parent) if (!part.visible) return false;
      return part === (interiors.of(interiors.drawn)?.scene ?? world.stage.scene);
    },
  };
}
const block = (x, z, closed = false, y = 5) => ({ host: `${x},${z}`, owner: 'cd'.repeat(32), visit: 'visiting', min: { x, z }, size: { x: 8, y, z: 8 }, closed });
const stands = ({ seen }, expected, said) => seen().toArray().forEach((found, axis) => near(found, expected[axis], 0.01, said));

test('the camera is behind the right shoulder from the start, and the person alone takes it nearer', async () => {
  const one = await page();
  const { player, button, canvas, down, run } = one;
  one.world.entities.player.postUpdate(0);
  one.controls.lateUpdate(0);
  stands(one, [0.75, 1.44, 6], 'at the start');
  player.face(1.2, 0);
  run(1);
  stands(one, [0.75, 1.44, 6], 'turned');
  assert.equal(one.shown(), true);
  say(canvas, 'wheel', { deltaY: -300 });
  run(1);
  stands(one, [0.75, 1.44, 3], 'nearer');
  say(canvas, 'wheel', { deltaY: 9999 });
  run(3);
  stands(one, [0.75, 1.44, 18], 'as far as it goes');
  down('KeyV');
  run(1 / 60);
  stands(one, [0, 1.6, 0], 'in the first person');
  assert.equal(one.shown(), false);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  say(button, 'click', {});
  run(2);
  stands(one, [0.75, 1.44, 6], 'in the third again');
  say(canvas, 'wheel', { deltaY: -520 });
  run(1);
  stands(one, [0, 1.6, 0], 'under a metre');
});

test('it is drawn in the third person at every pitch, beside every wall and above the ground', async () => {
  const box = block(0, 0);
  const one = await page([box]);
  const { player, body, view, world, run } = one;
  for (const [x, z] of [[-0.01, 4], [-0.3, 4], [8.01, 4], [4, -0.3], [4, 8.3], [-0.3, -0.3], [-0.9, 4], [30, 30]]) {
    for (let pitch = -1.5; pitch <= 1.5; pitch += 0.25) {
      for (let yaw = 0; yaw < 6.2; yaw += 0.4) {
        body.reset(at(x, 0, z));
        player.face(yaw, pitch);
        // Turning there is part of it.
        run(0.1, { rate: 20, each() {
          const { position } = view;
          assert.ok(position.y > 0, `${position.y} m up with the pitch ${pitch}`);
          assert.equal(world.entities.blockAt(position), null, `the camera is in the block from ${x},${z} at ${yaw},${pitch}`);
          assert.equal(one.shown(), true);
        } });
      }
    }
  }
  assert.equal(player.distance, 6);
  body.reset(at(30, 0, 30));
  player.face(0, 1.5);
  run(2);
  near(view.position.distanceTo(body.position.clone().add(at(0.75, 1.44, 0))), 1.44 / Math.sin(1.5) - 0.2, 1e-3, 'looking straight up');
  // Far out and looking up a little, it comes at the ground at a low angle.
  player.distance = 18;
  player.face(0, 0.1);
  run(2);
  near(view.position.y, 0.06, 1e-4, 'close to the ground');
});

test('what is in its way brings it in at once, and it goes out again at 8 a second whatever the frames', async () => {
  for (const rate of [30, 60, 144]) {
    const one = await page([block(-4, 10)]);
    const { body, run } = one;
    body.reset(at(0, 0, 8));
    run(1 / rate, { rate });
    // A side of a block is a thin box about it, a millimetre nearer.
    near(one.seen().z, 1.8, MM, 'before the wall');
    body.reset(at(0, 0, -20));
    run(0.5, { rate });
    near(one.seen().z, 6 - 4.2 * Math.exp(-4), 1e-4, `after half a second at ${rate}`);
  }
});

test('the view goes to another claim from where it was, and eases back from wherever that one left it', async () => {
  const one = await page();
  const { controls, body, view, run } = one;
  run(1);
  const home = view.position.clone();
  const other = controls.bind({ priority: 1 });
  other.camera.position.set(3, 1.9, -4);
  other.camera.quaternion.setFromEuler(new THREE.Euler(0, 2, 0));
  other.camera.fov = 40;
  other.camera.write = true;
  run(1 / 60);
  assert.ok(view.position.distanceTo(home) < 2 && view.fov > 60, `it was cut to ${view.position.toArray()} and ${view.fov} degrees`);
  run(2);
  assert.deepEqual([view.position.toArray(), view.fov], [[3, 1.9, -4], 40]);
  near(view.quaternion.angleTo(other.camera.quaternion), 0, 1e-6);
  // Given back, it leaves from there rather than jumping home, and arrives.
  other.camera.write = false;
  run(1 / 60);
  assert.ok(view.position.distanceTo(home) > 0.5);
  run(2);
  near(view.position.distanceTo(home), 0, 1e-6, 'home');
  assert.equal(view.fov, 70);
  // Walking off meanwhile, it keeps pace and only the gap it was left with fades.
  other.camera.write = true;
  run(1 / 60);
  other.camera.write = false;
  run(1, { meanwhile: () => (body.position.x += 0.1) });
  stands(one, [0.75, 1.44, 6], 'after a walk');
});

test('whoever is above has the keys and the body, and the person goes on with what is still down', async () => {
  const one = await page();
  const { controls, body, player, canvas, down, up, run } = one;
  const heard = [];
  const other = controls.bind({ priority: 1, onKeyDown: (code) => other.camera.write && Boolean(heard.push(code)), onZoom: () => other.camera.write });
  down('KeyW');
  run(1);
  near(body.velocity.z, -3, 1e-3, 'ahead');
  other.camera.write = true;
  // Where the body was after its last step: the picture of it catches up with it, and goes no farther.
  const from = body.at.clone();
  assert.ok(down('Tab').defaultPrevented);
  for (const code of ['KeyF', 'KeyV', 'Space', 'KeyE']) down(code);
  say(canvas, 'wheel', { deltaY: -9999 });
  run(0.5);
  assert.deepEqual(heard, ['Tab', 'KeyF', 'KeyV', 'Space', 'KeyE']);
  assert.ok(['KeyW', 'Tab', 'KeyF', 'Space'].every((code) => controls.given.keys.has(code)), `it is given ${[...controls.given.keys]}`);
  assert.deepEqual([controls.given.move, body.flying, player.distance], [[0, 1], false, 6]);
  near(body.position.distanceTo(from), 0, 1e-6, 'where it was');
  up('Space');
  other.camera.write = false;
  body.stop();
  run(1);
  near(body.velocity.z, -3, 1e-3, 'ahead again');
  up('KeyW');
  run(1);
  assert.equal(body.velocity.length(), 0);
});

test('the keys jump, ride, rise, sink and crouch, and a tap shorter than a tick counts', async () => {
  const one = await page();
  const { body, world, down, up, run } = one;
  let top = 0;
  down('Space');
  up('Space');
  run(1, { each: () => (top = Math.max(top, body.position.y)) });
  near(top, 1.5, 0.01, 'a jump');
  near(body.position.y, 0, 1e-5, 'down again');
  down('KeyC');
  run(1);
  near(world.graphics.camera.position.y, 1.12, 0.01, 'crouched');
  up('KeyC');
  down('Space');
  run(0.3);
  down('KeyF');
  run(1);
  assert.ok(world.mounts.riding && body.flying && body.position.y > 4, `flying at ${body.position.y}`);
  assert.equal(world.told, world.mounts.design.code);
  up('Space');
  down('KeyC');
  const { y } = body.position;
  run(0.8);
  assert.ok(body.position.y < y - 2);
  near(world.graphics.camera.position.y, 1.6 + riderEye(world.mounts.design), 0.01, 'nobody crouches on a mount');
  up('KeyC');
  // A shortcut in between does not end a climb, as it does not end a walk.
  down('Space');
  down('ControlLeft', { ctrlKey: true });
  up('ControlLeft');
  run(0.5);
  assert.ok(body.velocity.y > 5, `rising at ${body.velocity.y}`);
  up('Space');
  down('KeyF');
  run(3);
  assert.deepEqual([world.mounts.riding, world.told, body.flying, body.grounded], [false, undefined, false, true]);
  near(body.position.y, 0, 1e-5, 'down again');
  near(world.pose[7], 1.6, 1e-3, 'the head in the pose');
});

test('F gets one on the motorbike and off it, and it is no way to fly', async () => {
  const { world, body, player, down, up, run } = await page([], motorbike.ride);
  const { fov } = world.graphics.camera;
  down('KeyF');
  run(0.2);
  assert.deepEqual([world.mounts.riding, body.flying, world.told], [true, false, world.mounts.design.code]);
  down('KeyW');
  down('ShiftLeft');
  run(3);
  near(-body.velocity.z, 21.6, 0.1, 'the full speed');
  assert.ok(world.graphics.view.fov > fov + 8, `the view opens: ${world.graphics.view.fov}`);
  up('ShiftLeft');
  down('Space');
  down('KeyA');
  run(1);
  assert.ok(body.position.y < 1e-3 && player.avatar.mount.slide > 0.4 && player.avatar.mount.slip > 0.8, `it slides: ${player.avatar.mount.slide}`);
  for (const key of ['Space', 'KeyA']) up(key);
  run(1);
  // The front comes up, and the head that is sent goes back by as much as others need to see it.
  near(Math.hypot(player.drive.head.position.x - body.position.x, player.drive.head.position.z - body.position.z), 0, 1e-3, 'the head over the feet');
  down('Space');
  run(1.2);
  near(player.avatar.mount.rear, (42 * Math.PI) / 180, 0.03, 'the front up');
  near(Math.hypot(player.drive.head.position.x - body.position.x, player.drive.head.position.z - body.position.z), rearedEye(world.mounts.design, player.avatar.mount.rear)[1], 0.01, 'the head behind the feet');
  for (const key of ['Space', 'KeyW']) up(key);
  run(1);
  assert.equal(player.avatar.mount.rear, 0);
  up('KeyF');
  down('KeyF');
  run(2);
  assert.deepEqual([world.mounts.riding, world.told, player.avatar.mount], [false, undefined, undefined]);
  near(world.graphics.view.fov, fov, 0.01, 'the view as it was');
  assert.equal(body.velocity.length(), 0);
});

test('what is typed, what goes with ctrl, and what was down when the page lost the focus move nobody', async () => {
  const { controls, body, window, document, canvas, down, run } = await page();
  document.activeElement = Object.assign(new Element(), { field: true });
  for (const code of ['KeyW', 'Space', 'KeyF']) assert.equal(down(code).defaultPrevented, false);
  document.activeElement = null;
  for (const code of ['KeyW', 'KeyF', 'KeyV']) down(code, { ctrlKey: true });
  run(0.5);
  near(body.position.length(), 0, 1e-5, 'where they were');
  assert.deepEqual([body.flying, controls.given.keys.size], [false, 0]);
  let asked = 0;
  controls.on('back', () => (asked += 1));
  down('Escape');
  assert.equal(asked, 1);
  down('KeyW');
  run(0.1);
  say(window, 'blur', {});
  run(1);
  assert.equal(body.velocity.length(), 0);
  // The lock that ends with the page still in focus is Escape.
  document.pointerLockElement = canvas;
  say(document, 'pointerlockchange', {});
  document.pointerLockElement = null;
  say(document, 'pointerlockchange', {});
  run(0.1);
  assert.equal(asked, 1);
  run(0.1);
  assert.equal(asked, 2);
});

test('the touch button is Space, and twice within 0.4 s it gets on or off a mount', async () => {
  const { controls, body, jump, finger, run } = await page();
  const tap = (after) => {
    finger('pointerdown', 7, 0, 0, jump);
    run(0.05);
    finger('pointerup', 7, 0, 0, jump);
    run(after);
  };
  tap(1.5);
  assert.equal(body.flying, false);
  near(body.position.y, 0, 1e-5, 'down again');
  tap(0.45);
  tap(0);
  assert.equal(body.flying, false);
  run(1.5);
  tap(0.1);
  tap(0);
  assert.equal(body.flying, true);
  finger('pointerdown', 7, 0, 0, jump);
  run(1);
  assert.ok(body.position.y > 4 && controls.given.keys.has('Space'));
  finger('pointerup', 7, 0, 0, jump);
  tap(0.1);
  tap(2);
  assert.equal(body.flying, false);
  near(body.position.y, 0, 1e-5, 'down again');
  // Whoever is above keeps it, and the second tap with it.
  const other = controls.bind({ priority: 1, onKeyDown: () => true });
  other.camera.write = true;
  tap(0.1);
  tap(0);
  other.camera.write = false;
  run(0.1);
  assert.equal(body.flying, false);
});

test('the click of a finger whose pad is gone from under it does not capture the mouse', async () => {
  const { canvas, emote, finger } = await page();
  let captured = 0;
  canvas.requestPointerLock = () => { captured += 1; };
  finger('pointerdown', 1, 0, 0, emote);
  say(canvas, 'click', {});
  assert.equal(captured, 0);
  say(canvas, 'pointerdown', { pointerId: 2, pointerType: 'mouse' });
  say(canvas, 'click', {});
  assert.equal(captured, 1);
});

test('one finger steers, another turns the view, and two beside the stick pinch', async () => {
  const { player, controls, body, finger, run } = await page();
  finger('pointerdown', 1, 100, 100);
  finger('pointermove', 1, 100, 85);
  run(1);
  assert.ok(body.velocity.z < -0.3 && body.velocity.z > -2.9, `a stick pushed half way walks at ${body.velocity.z}`);
  finger('pointermove', 1, 100, 20);
  finger('pointerdown', 2, 500, 300);
  finger('pointermove', 2, 400, 300);
  run(1);
  near(body.yaw, 0.5, 1e-9, 'turned');
  near(body.velocity.length(), 6, 0.01, 'at its edge');
  finger('pointerdown', 3, 500, 300);
  finger('pointermove', 3, 450, 300);
  run(1 / 60);
  near(player.distance, 8, 1e-9, 'pinched together');
  near(body.yaw, 0.5, 1e-9, 'two fingers turn nothing');
  for (const id of [1, 2, 3]) finger('pointerup', id, 0, 0);
  run(1);
  assert.deepEqual([body.velocity.length(), controls.given.move], [0, [0, 0]]);
});

test('whoever flies onto a closed block stands on it, and drops in and walks when it opens', async () => {
  const roof = block(-4, -20, true);
  const one = await page([roof]);
  const { body, player, down, up, run } = one;
  one.world.mounts.ride(true);
  body.reset(at(0, 9, -16));
  down('KeyC');
  run(2);
  // Flying, a millimetre over it.
  near(body.position.y, 5, MM, 'flying on the roof');
  down('KeyF');
  up('KeyC');
  run(1);
  assert.deepEqual([body.grounded, one.shown()], [true, true]);
  near(body.position.y, 5, 1e-5, 'on the roof');
  down('KeyF');
  roof.closed = false;
  run(0.1);
  down('KeyF');
  run(2);
  assert.deepEqual([body.flying, body.grounded, one.shown()], [false, true, true]);
  near(body.position.y, 0, 1e-5, 'in it');
  // The wall is four metres behind them.
  stands(one, [0.75, 1.44, 3.8], 'inside');
});

test('whoever comes out of a block back onto their mount comes to its speed over a while, and can stop within the lane', async () => {
  // Along +z, out of the block and across the lane. They start 6 m inside, so they run by the time they are at the wall.
  const out = async (after) => {
    const { world, body, player, down, up, run } = await page([block(-4, -8)], motorbike.ride);
    world.mounts.ride(true);
    body.reset(at(0, 0, -6));
    player.face(Math.PI, 0);
    down('ShiftLeft');
    down('KeyW');
    while (body.position.z < 0) run(1 / 60);
    const speeds = [];
    run(after, { each: () => speeds.push(body.velocity.z) });
    up('KeyW');
    run(1);
    return { speeds, stopped: body.position.z };
  };
  const { speeds } = await out(3);
  near(speeds[0], 6, 0.3, 'the speed at the wall');
  assert.ok(speeds.every((speed, tick) => tick === 0 || speed >= speeds[tick - 1] - 1e-9), 'it only grows');
  assert.ok(speeds[60] < 13 && speeds[60] > 8, `after a second: ${speeds[60]}`);
  near(speeds.at(-1), 21.6, 0.1, 'the full speed');
  // Half a second to see where one is and let go of the key.
  const { stopped } = await out(0.5);
  assert.ok(stopped < LANE_M / 2 + 1, `they stop ${stopped} m on`);
  // On foot the street is no faster than a block.
  const { body, down, run } = await page();
  down('ShiftLeft');
  down('KeyW');
  run(3);
  near(-body.velocity.z, 6, 0.01, 'the speed of somebody on foot');
});

test('when flying just under the roof, the camera stays inside with the visitor', async () => {
  const box = block(-4, -20);
  const { body, run, view, world } = await page([box]);
  body.reset(at(0, box.size.y - 1.44 - 0.0009, -16));
  body.toggleFlying(true);
  run(1);
  assert.equal(world.entities.blockAt(view.position), box, `camera height was ${view.position.y}`);
});

test('running, jumping, flying and the third person go on through the open sides of a block, and the picture is not cut', async () => {
  const box = block(-4, -20);
  const ways = {
    'in, through and out': [[0, 0, -8], 0, 0, ['KeyW']],
    'as fast as one runs': [[0, 0, -4], 0, 0, ['KeyW', 'ShiftLeft']],
    backwards: [[0, 0, -8], Math.PI, 0, ['KeyS']],
    'in a jump': [[-8, 0, -16], -Math.PI / 2, 0, ['KeyW', 'Space']],
    'in flight out through the top': [[0, 0, -15], 0, 1.4, ['KeyF', 'KeyW']],
    'up backwards': [[0, 0, -15], 0, -1.4, ['KeyF', 'KeyS']],
  };
  for (const [name, [from, yaw, pitch, keys]] of Object.entries(ways)) {
    for (const [rate, furnished] of [[30, true], [60, true], [60, false], [144, true]]) {
      const one = await page([box], DIVES);
      if (furnished) await one.furnish(box);
      const { body, player, view, world, down, run } = one;
      body.reset(at(...from));
      player.face(yaw, pitch);
      run(1, { rate });
      for (const code of keys) down(code);
      // The point the camera turns about, which is in the person.
      const pivot = () => body.position.clone().add(at(0, 1.44, 0));
      const within = new Set();
      let far = view.position.distanceTo(pivot());
      run(3, { rate, each() {
        const now = view.position.distanceTo(pivot());
        // It has 0.4 s for the whole way to them, and takes all of that.
        assert.ok(far - now <= (6.1 / 0.4 / rate) * 1.2 + 0.05, `${name} at ${rate}: the camera went from ${far} to ${now} m from the person`);
        assert.ok(now - far < 6.2 * (1 - Math.exp(-8 / rate)) + 0.1, `${name} at ${rate}: the camera went out from ${far} to ${now} m`);
        far = now;
        within.add(world.entities.blockAt(body.position) !== null);
        assert.equal(world.entities.blockAt(view.position), world.entities.blockAt(pivot()), `${name} at ${rate}: the camera and the person are on two sides of a wall`);
        assert.equal(world.graphics.covered, furnished && world.entities.blockAt(pivot()) !== null, `${name} at ${rate}: the picture is of the other side`);
        assert.equal(one.shown(), true);
      } });
      assert.deepEqual([...within].length, 2, `${name}: they went through no wall`);
      // On the street nobody flies but on a mount.
      assert.equal(body.flying, keys.includes('KeyF') && !world.entities.blockAt(body.position), name);
      assert.equal(world.mounts.riding, body.flying, name);
    }
  }
});

test('whoever presses against a wall as it opens, or starts close to one, has the camera with them once they are through', async () => {
  for (const [closed, from] of [[true, 0.3], [false, 0.4], [false, 0.8]]) {
    for (const distance of [6, 18]) {
      const box = block(-4, -20, closed);
      const one = await page([box]);
      const { body, player, world, down, run } = one;
      if (!closed) await one.furnish(box);
      player.distance = distance;
      body.reset(at(0, 0, -12 + from));
      run(3);
      down('KeyW');
      if (closed) {
        run(0.5);
        near(body.position.z, -11.7, MM, 'at the wall');
        near(one.seen().z, distance, 0.01, 'a wall that is closed brings it no nearer');
        box.closed = false;
        await one.furnish(box);
      }
      let was = one.seen();
      let covered = false;
      run(1, { each() {
        const now = one.seen();
        // They are through in a tenth of a second, so it takes at least five frames and no one of them has it all.
        assert.ok(was.distanceTo(now) < 0.18 * distance + 0.05, `from ${from} m the camera went from ${was.toArray()} to ${now.toArray()}`);
        if (world.graphics.covered && !covered) assert.ok(now.z < 0.01, `the picture changed with the camera ${now.z} m behind`);
        covered = world.graphics.covered;
        was = now;
        assert.equal(one.shown(), true);
      } });
      assert.equal(covered, true);
    }
  }
});

test('whoever stops in a doorway has the camera as far away as there is room on their side of it', async () => {
  const box = block(-4, -20);
  const one = await page([box]);
  const { body, player, view, world, down, up, run } = one;
  await one.furnish(box);
  /** Walks to the place `z` by a key, stops there, and gives how far behind the camera is a while later. */
  const stop = (yaw, code, z) => {
    player.face(yaw, 0);
    const way = Math.sign(z - body.position.z);
    down(code);
    while ((z - 0.3 * way - body.position.z) * way > 0) run(1 / 60);
    up(code);
    run(1);
    // To the very place, which nobody meets to the centimetre.
    body.reset(at(0, 0, z));
    run(1.5);
    assert.equal(one.shown(), true);
    assert.equal(world.graphics.covered, z < -12);
    assert.equal(world.entities.blockAt(view.position) !== null, z < -12, `at ${z} the camera is on the other side`);
    return one.seen().z;
  };
  for (const past of [-0.2, -0.1, -0.01, 0.01, 0.1, 0.2]) {
    const room = (metres) => Math.max(0, Math.min(6, metres - 0.2));
    // `past` is how far on their way they are through the wall, which is at -12.
    body.reset(at(0, 0, -9));
    near(stop(0, 'KeyW', -12 - past), past > 0 ? room(past) : 6, 0.01, `walking in, ${past} m past the wall`);
    body.reset(at(0, 0, -9));
    near(stop(Math.PI, 'KeyS', -12 - past), past > 0 ? 6 : room(-past), 0.01, `backing in, ${past} m past the wall`);
    body.reset(at(0, 0, -15));
    near(stop(Math.PI, 'KeyW', -12 + past), past > 0 ? room(past) : 6, 0.01, `walking out, ${past} m past the wall`);
    body.reset(at(0, 0, -15));
    near(stop(0, 'KeyS', -12 + past), past > 0 ? 6 : room(-past), 0.01, `backing out, ${past} m past the wall`);
  }
  // Level with the top there is room all around.
  body.toggleFlying(true);
  player.face(0, 0);
  for (let y = 2.8; y < 5.4; y += 0.1) {
    body.reset(at(0, y, -19));
    run(1.5);
    near(one.seen().z, 6, 0.01, `${y} m up in a block of 5 m`);
  }
});

test('whoever goes about in a low block and jumps there stays in it, with the camera behind them', async () => {
  for (const y of [1, 2, 2.5, 3]) {
    const box = block(-4, -20, false, y);
    const one = await page([box]);
    const { body, world, down, up, run } = one;
    const inside = await one.furnish(box);
    inside.asks = { player: { position: [0, 0, 0], yaw: 0 }, view: { position: [0, 0.5, 1], rotation: [0, 0, 0, 1], fov: 60 } };
    body.reset(at(0, 0, -16));
    run(0.1);
    assert.equal(world.interiors.steering, true);
    down('Escape');
    run(0.2);
    assert.equal(world.interiors.steering, true);
    const ask = inside.asks;
    inside.asks = null;
    run(2);
    near(one.seen().z, 3.8, 0.01, `in a block ${y} m high`);
    let top = 0;
    down('Space');
    up('Space');
    run(1.5, { each() {
      top = Math.max(top, body.position.y);
      assert.deepEqual([world.graphics.covered, world.interiors.steering, one.shown()], [true, false, true], `${body.position.y} m up in a block ${y} m high`);
    } });
    assert.ok(top > 1.4);
    assert.equal(inside.entered, 1);
    // Out over the top and in again is another visit.
    down('KeyF');
    down('Space');
    run(1.5);
    assert.equal(world.graphics.covered, false);
    inside.asks = ask;
    up('Space');
    down('KeyC');
    run(2);
    // They are on their mount now, which stops at the roof until they get off.
    assert.deepEqual([world.mounts.riding, inside.entered, world.graphics.covered], [true, 1, false]);
    near(body.position.y, y, MM, 'on the roof');
    up('KeyF');
    down('KeyF');
    run(1);
    assert.equal(world.interiors.steering, true);
  }
});

test('a program may walk its visitor along the wall, and has let them go once they are 0.3 m past it', async () => {
  const box = block(-4, -20);
  const one = await page([box]);
  const { world, body, run } = one;
  const inside = await one.furnish(box);
  inside.asks = { player: { position: [0, 0, 4], yaw: 0 }, view: { position: [0, 2, 0], rotation: [0, 0, 0, 1], fov: 60 } };
  body.reset(at(0, 0, -16));
  run(0.1);
  for (const [z, held] of [[4, true], [4.29, true], [4.31, false]]) {
    inside.asks.player.position[2] = z;
    run(0.1);
    assert.deepEqual([world.interiors.steering, world.graphics.covered], [held, held], `${z - 4} m past the wall`);
  }
  near(body.position.z, -11.69, 1e-6);
});

test('a program that has the page draw nobody it knows does not hide its visitor from themselves', async () => {
  const box = block(-4, -20);
  const one = await page([box]);
  const inside = await one.furnish(box);
  inside.known.visible = false;
  one.body.reset(at(0, 0, -16));
  one.run(1);
  assert.deepEqual([one.world.graphics.covered, one.shown()], [true, true]);
});

test('in a page that nobody sees the program goes on, the visitor falls, and nothing is drawn', async () => {
  const box = block(-4, -20);
  const one = await page([box]);
  const inside = await one.furnish(box);
  let [updates, pictures] = [0, 0];
  inside.update = () => { updates += 1; };
  inside.render = () => { pictures += 1; };
  one.body.reset(at(0, 0, -16));
  one.run(0.5);
  one.body.push([0, 10, 0]);
  one.run(0.2, { rate: 20 });
  assert.ok(one.body.position.y > 1);
  one.world.graphics.hidden = true;
  [updates, pictures] = [0, 0];
  one.run(2, { rate: 20 });
  assert.deepEqual([updates, pictures, one.world.graphics.covered], [40, 0, true]);
  near(one.body.position.y, 0, 1e-5, 'landed');
  near(one.world.pose[1], 0, 1e-5, 'landed for the others');
  one.world.graphics.hidden = false;
  one.run(0.1);
  assert.ok(pictures > 0);
});

test('the wait for a block that loads does not run out while nobody sees the page', async () => {
  const box = { ...block(-4, -12, true), loading: true };
  const one = await page([box]);
  one.body.reset(at(0, 0, -3.6));
  one.down('KeyW');
  one.run(1);
  one.up('KeyW');
  assert.equal(one.world.interiors.entering, box.host);
  one.world.graphics.hidden = true;
  one.run(30, { rate: 20 });
  assert.equal(one.world.interiors.entering, box.host, 'given up while the page was hidden');
  one.world.graphics.hidden = false;
  one.run(9);
  assert.equal(one.world.interiors.entering, box.host);
  one.run(2);
  assert.equal(one.world.interiors.entering, undefined);
});

test('where a block forbids flight one stops flying, falls, and jumps as ever', async () => {
  const box = { ...block(-4, -4), size: { x: 8, y: 60, z: 8 } };
  const { furnish, body, controls, down, up, run } = await page([box]);
  const inside = await furnish(box);
  down('KeyF');
  run(0.1);
  up('KeyF');
  down('Space');
  run(1);
  up('Space');
  assert.ok(body.flying && body.position.y > 2);
  inside.flies = false;
  run(1 / 60);
  assert.equal(body.flying, false);
  run(3);
  near(body.position.y, 0, 1e-5, 'on the ground');
  down('Space');
  run(0.1);
  up('Space');
  const rising = body.velocity.y;
  assert.ok(!body.grounded && rising > 0);
  // F does nothing to a jump either.
  down('KeyF');
  run(1 / 60);
  up('KeyF');
  assert.ok(!body.flying && body.velocity.y > 0 && body.velocity.y < rising);
  run(2);
  controls.flightPressed = true;
  run(0.2);
  assert.ok(!body.flying && body.grounded);
  inside.flies = true;
  run(0.2);
  assert.equal(body.flying, false, 'what was pressed meanwhile is forgotten');
});

test('Escape and releasing the pointer leave control with the block until the visitor exits', async () => {
  const box = block(-4, -20);
  const one = await page([box]);
  const { world, body, down, run, document, canvas } = one;
  const inside = await one.furnish(box);
  inside.asks = { player: { position: [0, 2, 0], yaw: 0 }, view: { position: [0, 3, 0], rotation: [0, 0, 0, 1], fov: 60 } };
  body.reset(at(0, 0, -16));
  run(0.1);
  down('Escape');
  down('CapsLock', { key: 'Escape' });
  document.pointerLockElement = canvas;
  say(document, 'pointerlockchange', {});
  document.pointerLockElement = null;
  say(document, 'pointerlockchange', {});
  run(0.3);
  assert.deepEqual([world.interiors.steering, inside.given.held, body.position.y], [true, 1, 2]);
  assert.equal(world.interiors.leave(), true);
  run(0.1);
  assert.deepEqual([world.interiors.steering, world.graphics.covered], [false, false]);
  // Back on the ground, which the body stands a few micrometres over.
  assert.ok(Math.abs(body.position.y) < 1e-4, `the person stands at ${body.position.y}`);
});

test('a program refused after three silences stays refused when its block is briefly listed elsewhere', async () => {
  const one = await page();
  const { world, body, run } = one;
  const [host, owner] = ['a1'.padEnd(64, '0'), 'cd'.repeat(32)];
  const list = (x) => world.entities.blockSeen(host, owner, Int32Array.of(x, -20, 8, 8, 5, 8));
  list(-4);
  const inside = await one.furnish(world.entities.blocks.get(host));
  inside.asks = { player: { position: [0, 0, 0], yaw: 0 }, view: { position: [0, 2, 0], rotation: [0, 0, 0, 1], fov: 60 } };
  body.reset(at(0, 0, -16));
  run(0.1);
  assert.equal(world.interiors.steering, true);
  for (let i = 1; i <= 3; i++) {
    inside.silent = () => true;
    run(0.1);
    inside.silent = () => false;
    run(0.1);
    assert.equal(world.interiors.steering, i < 3);
  }
  // The visit is to the ground they stand on, and lasts while they have not left it.
  list(40);
  run(0.1);
  assert.equal(world.graphics.covered, false);
  list(-4);
  run(0.1);
  assert.deepEqual([world.graphics.covered, world.interiors.steering], [true, false]);
});

/** A block 12 m high whose inside is ready and has its walls solid, with one door in its wall at +z that leads to `arrive`. */
async function walled(arrive = [-2, 0, -2]) {
  const box = { ...block(-4, -20), size: { x: 8, y: 12, z: 8 } };
  const one = await page([box]);
  const inside = await one.furnish(box);
  inside.walls = true;
  inside.doors = [{ face: 2, at: 2, width: 2, height: 2.4, arrive, yaw: Math.PI / 2 }];
  return { ...one, box, inside };
}

test('entering away from the door keeps its arrival and the walls and roof hold whoever is inside', async () => {
  const one = await walled();
  const { world, body, down, up, run, inside } = one;
  // Four metres away from the doorway, on the same wall.
  body.reset(at(-2, 0, -10));
  down('KeyW');
  run(1);
  assert.equal(inside.entered, 1);
  assert.equal(world.graphics.covered, true);
  assert.equal(world.interiors.walled, true);
  // Walking on, along -x as they now face, the wall inside stops them.
  run(1);
  near(body.position.x, -3.7, MM, 'at the wall inside');
  near(body.position.z, -18, MM, 'along it');
  one.player.face(0, 0);
  run(2);
  near(body.position.z, -19.7, MM, 'at the far wall');
  up('KeyW');
  // Nor out through the roof.
  down('KeyF');
  run(0.1);
  up('KeyF');
  down('Space');
  run(5);
  up('Space');
  near(body.position.y, 10.2, MM, 'under the roof');
  assert.deepEqual([world.graphics.covered, inside.entered], [true, 1]);
});

test('unnamed exits, the tablet and failures return the visitor to the side they entered', async () => {
  const { world, player, body, run, inside, down, up } = await walled();
  const goIn = () => {
    body.reset(at(-4.3, 0, -15));
    player.face(-Math.PI / 2, 0);
    down('KeyW');
    run(0.1);
    up('KeyW');
    assert.equal(world.graphics.covered, true);
  };
  const outFront = (said) => {
    near(body.position.x, -5, MM, said);
    near(body.position.z, -15, MM, said);
    near(body.yaw, Math.PI / 2, MM, said);
    assert.deepEqual([world.graphics.covered, world.interiors.walled, world.interiors.steering], [false, false, false], said);
  };
  goIn();
  inside.leaves = -1;
  run(0.1);
  outFront('asked by the program');
  goIn();
  inside.leaves = 0;
  run(0.1);
  near(body.position.x, 2, MM, 'the named exit');
  near(body.position.z, -11, MM, 'a step outside');
  near(body.yaw, Math.PI, MM, 'facing away from the named exit');
  // The tablet's way out takes them also while the program holds them.
  goIn();
  inside.asks = { player: { position: [0, 0, 0], yaw: 0 }, view: { position: [0, 2, 0], rotation: [0, 0, 0, 1], fov: 60 } };
  run(0.1);
  assert.equal(world.interiors.steering, true);
  assert.equal(world.interiors.leave(), true);
  run(1 / 60);
  outFront('by the tablet');
  run(0.5);
  outFront('a moment later');
  assert.equal(world.interiors.leave(), false);
  inside.asks = null;
  goIn();
  inside.update = () => {
    throw new Error('it broke');
  };
  const error = console.error;
  console.error = () => {};
  run(0.1);
  console.error = error;
  outFront('when it failed');
});

for (const exit of ['program', 'tablet']) {
  test(`the visitor stays outside after leaving via the ${exit} even if the program took control before the next physics step`, async () => {
    const { world, body, run, inside, down, up } = await walled();
    inside.asks = { player: { position: [0, 2, 0], yaw: 0 }, view: { position: [0, 3, 0], rotation: [0, 0, 0, 1], fov: 60 } };
    // Two pictures per physics step. The first shows the arrival, the next gives the program control.
    const frames = { rate: 100 };
    body.reset(at(2, 0, -11.7));
    down('KeyW');
    run(0.5, frames);
    up('KeyW');
    assert.equal(world.interiors.steering, true);
    if (exit === 'program') inside.leaves = 0;
    else assert.equal(world.interiors.leave(), true);
    run(0.5, frames);
    assert.equal(inside.entered, 1);
    assert.deepEqual([world.graphics.covered, world.interiors.steering], [false, false]);
    near(body.position.z, -11, MM);
    // Facing away from the door, walk backwards into it again.
    down('KeyS');
    run(0.5, frames);
    up('KeyS');
    assert.equal(inside.entered, 2);
    assert.equal(world.interiors.steering, true);
  });
}

test('a program that holds its visitor behind solid walls cannot stand them past one', async () => {
  const { world, body, run, inside, down, up } = await walled();
  body.reset(at(2, 0, -11.7));
  down('KeyW');
  run(0.1);
  up('KeyW');
  inside.asks = { player: { position: [0, 0, 4.4], yaw: 0 }, view: { position: [0, 2, 0], rotation: [0, 0, 0, 1], fov: 60 } };
  run(0.2);
  near(body.position.z, -12, 1e-6, 'at the wall and no farther');
  assert.deepEqual([world.interiors.steering, world.graphics.covered], [true, true]);
});

test('standing still, passing along the wall or pressing into a sealed block leaves the visitor outside', async () => {
  const { world, body, run, inside, down, up } = await walled();
  body.reset(at(2, 0, -11.7));
  run(0.2);
  down('KeyA');
  run(0.3);
  up('KeyA');
  inside.doors = [];
  down('KeyW');
  run(0.5);
  assert.equal(inside.entered, 0);
  assert.equal(world.interiors.entering, undefined);
});

test('a mount stops at every side of a block, whatever its state, and its rider goes in once they are off it', async () => {
  const kinds = {
    'without an inside': [],
    'with its inside ready': [{ ready: true }],
    'with solid walls': [{ ready: true, walls: true }],
    'still loading': [{ loading: true }],
  };
  for (const [name, [{ ready, walls, loading } = {}]] of Object.entries(kinds)) for (const rate of [30, 144]) {
    const box = { ...block(-4, -20, !!loading), loading };
    const { world, body, player, down, up, run, furnish } = await page([box], motorbike.ride);
    const inside = ready && await furnish(box);
    if (walls) Object.assign(inside, { walls: true, doors: [{ face: 2, at: 2, width: 2, height: 2.4, arrive: [-2, 0, -2], yaw: 0 }] });
    let notice = '';
    world.interiors.on('closed', (why) => { notice = why; });
    const outside = () => {
      assert.deepEqual([world.mounts.riding, world.interiors.entering, world.graphics.covered, world.entities.blockAt(body.position)], [true, undefined, false, null], `${name} at ${rate}`);
    };
    world.mounts.ride(true);
    // Along the wall, close by, which says nothing.
    body.reset(at(-3, 0, -11.5));
    player.face(-Math.PI / 2, 0);
    down('KeyW');
    run(1, { rate, each: outside });
    assert.equal(notice, '');
    up('KeyW');
    // At the wall from each side, as fast as it goes.
    for (const [x, z, yaw] of [[0, 14, 0], [0, -46, Math.PI], [30, -16, Math.PI / 2], [-30, -16, -Math.PI / 2]]) {
      body.reset(at(x, 0, z));
      world.mounts.ride(false);
      player.face(yaw, 0);
      world.mounts.ride(true);
      down('KeyW');
      down('ShiftLeft');
      run(4, { rate, each: outside });
      up('ShiftLeft');
      near(Math.max(Math.abs(body.position.x), Math.abs(body.position.z + 16)), 4.3, 0.01, `${name} at ${rate}: at the wall`);
      assert.equal(notice, 'Get off your mount to go in');
      up('KeyW');
      run(1, { rate, each: outside });
    }
    down('KeyF');
    run(0.1, { rate });
    assert.equal(world.mounts.riding, false);
    down('KeyW');
    run(1, { rate });
    if (loading) assert.equal(world.interiors.entering, box.host);
    else assert.ok(world.entities.blockAt(body.position), `${name} at ${rate}: they walk in`);
    if (ready) assert.equal(inside.entered, 1);
  }
});

test('a rider around whom a block is put up is on their feet in it, walks out, and is back on their mount', async () => {
  const { world, body, down, up, run } = await page();
  world.mounts.ride(true);
  body.reset(at(0, 0, -16));
  // Held down to the ground in flight, which leaves the feet a hair under it.
  down('KeyC');
  run(1);
  up('KeyC');
  const box = block(-4, -20);
  world.entities.blocks.set(box.host, box);
  body.position.y = -3e-6;
  run(0.1);
  assert.deepEqual([world.mounts.riding, world.entities.blockAt(body.position)], [false, box]);
  down('KeyW');
  run(3);
  up('KeyW');
  assert.ok(body.position.z < -20.3, `at ${body.position.z}`);
  assert.equal(world.mounts.riding, true);
});

test('a ready enclosed block has a flyer get off at street level, and puts nobody back into it on a mount', async () => {
  const { body, down, up, run, world, inside } = await walled();
  body.reset(at(0, 2, -10));
  down('KeyF');
  run(0.1);
  up('KeyF');
  down('KeyW');
  run(0.8);
  near(body.position.z, -11.7, MM);
  assert.equal(world.interiors.entering, undefined);
  assert.equal(inside.entered, 0);
  assert.ok(body.flying);
  down('KeyC');
  run(1);
  up('KeyC');
  assert.deepEqual([inside.entered, world.interiors.entering, world.mounts.riding], [0, undefined, true]);
  down('KeyF');
  run(0.5);
  up('KeyF');
  up('KeyW');
  assert.equal(inside.entered, 1);
  assert.equal(body.flying, false);

  assert.ok(world.interiors.leave());
  run(0.3);
  assert.deepEqual([world.mounts.riding, body.flying], [false, false], 'on their feet, as they came');
  down('KeyF');
  down('KeyS');
  run(0.5);
  assert.deepEqual([inside.entered, world.mounts.riding], [1, true]);
});

test('the automatic step stays level even when looking up', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, player, down, up, run, furnish, world } = await page([box]);
  body.reset(at(0, 0, -11.05));
  player.face(0, Math.PI / 4);
  down('KeyW');
  down('KeyC');
  run(0.1);
  up('KeyW');
  up('KeyC');
  run(1);
  assert.equal(world.interiors.entering, box.host);
  near(body.position.y, 0, MM);
  const inside = await furnish(box);
  box.closed = false;
  run(1);
  assert.equal(inside.entered, 1);
  near(body.pitch, Math.PI / 4, MM);
});

test('an inward step starts entry before the host answers, and letting go completes the walk', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, up, run, furnish, world } = await page([box]);
  body.reset(at(0, 0, -11.05));
  down('KeyW');
  run(0.06);
  assert.equal(world.interiors.entering, box.host);
  assert.ok(body.position.z > -11.6);
  up('KeyW');
  run(0.8);
  assert.equal(world.interiors.entering, box.host);
  assert.ok(body.position.z > -12);
  const inside = await furnish(box);
  box.closed = false;
  run(1);
  assert.equal(inside.entered, 1);
  assert.equal(world.interiors.entering, undefined);
  assert.ok(body.position.z < -12 - body.geometry.radius && body.position.z > -13);
});

test('backing out, strafing, jumping, flight and Escape cannot interrupt the approach', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, up, run, furnish, world } = await page([box]);
  body.reset(at(0, 0, -11.05));
  down('KeyW');
  run(0.1);
  up('KeyW');
  const keys = ['KeyS', 'KeyD', 'Escape', 'KeyF', 'Space'];
  for (const key of keys) down(key);
  run(0.7);
  assert.equal(world.interiors.entering, box.host);
  assert.equal(body.flying, false);
  near(body.position.x, 0, MM);
  near(body.position.y, 0, MM);
  near(body.position.z, -11.7, MM);
  const inside = await furnish(box);
  box.closed = false;
  world.entry = { progress: 1 };
  run(0.6);
  assert.equal(inside.entered, 1);
  assert.equal(world.interiors.drawn, box.host);
  for (const key of keys) up(key);
  world.entry.progress = 0;
  down('KeyS');
  run(0.7);
  assert.equal(world.interiors.drawn, undefined);
});

test('new bytes extend entry even within one percent and leave time for preparation', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, up, run, world, furnish } = await page([box]);
  const files = { host: box.host, progress: { bytes: 0, bytesTotal: 10000 }, complete: false };
  world.content.list = () => [files];
  world.entry = { reducedMotion: true, progress: 0 };
  let notice;
  world.interiors.on('closed', text => { notice = text; });
  body.reset(at(0, 0, -11.1));
  down('KeyW');
  run(0.2);
  up('KeyW');
  for (const bytes of [101, 102, 9999, 10000]) {
    world.time += 9;
    files.progress.bytes = bytes;
    files.complete = bytes === 10000;
    run(0.1);
    assert.equal(world.interiors.entering, box.host);
    assert.equal(world.interiors.entryDownload, bytes / files.progress.bytesTotal);
    assert.equal(notice, files.complete ? 'Entering block…' : `Downloading block · ${Math.floor(bytes / 100)}%`);
  }
  world.time += 9;
  run(0.1);
  const inside = await furnish(box);
  box.closed = false;
  run(1);
  assert.equal(inside.entered, 1);
  assert.equal(world.interiors.entryDownload, undefined);
});

test('10 seconds without new bytes from the chosen block ends entry', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, run, world } = await page([box]);
  const progress = { bytes: 0, bytesTotal: 100 };
  world.content.list = () => [{ host: 'other', progress: { bytes: world.time, bytesTotal: 100 } }, { host: box.host, progress }];
  body.reset(at(0, 0, -11.1));
  down('KeyW');
  run(0.2);
  world.time += 8;
  progress.bytes = 42;
  run(0.1);
  world.time += 9;
  run(0.1);
  assert.equal(world.interiors.entering, box.host);
  world.time += 1;
  run(0.1);
  assert.equal(world.interiors.entering, undefined);
  assert.equal(world.interiors.entryDownload, undefined);
});

test('a visitor whose link to the block never opened reads what may be in the way, until it opens', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, up, run, world } = await page([box]);
  let unlinked = true;
  let notice;
  world.network.unlinked = (host) => host === box.host && unlinked;
  world.interiors.on('closed', (text) => { notice = text; });
  body.reset(at(0, 0, -11.1));
  down('KeyW');
  run(0.2);
  up('KeyW');
  world.time += 11;
  run(0.1);
  assert.equal(world.interiors.entering, undefined);
  assert.equal(notice, 'Can’t connect to this block. A VPN or your network may be blocking it.');
  unlinked = false;
  run(0.1);
  assert.equal(notice, '');
  down('KeyW');
  run(0.2);
  assert.equal(world.interiors.entering, box.host, 'they need not step away first');
});

test('a large interior is waited for while it is built and got ready, and given up once it stands still', async () => {
  const box = { ...block(-4, -20, true), loading: true };
  const { body, down, up, run, world } = await page([box]);
  world.content.list = () => [{ host: box.host, progress: { bytes: 100, bytesTotal: 100 }, complete: true }];
  body.reset(at(0, 0, -11.1));
  down('KeyW');
  run(0.2);
  up('KeyW');
  const program = new Program(world, box.host);
  world.entities.programs.set(box.host, program);
  let making;
  world.interiors.hold(program, box.owner, { create: (host) => ((making = host), new Promise(() => {})), stop() {} });
  const later = (seconds) => { world.time += seconds; run(0.1); };
  for (let waited = 0; waited < 54; waited += 9) later(9);
  assert.equal(world.interiors.entering, box.host, 'given up while its program built it');
  for (const fraction of [0, 0.2, 0.21, 0.9]) {
    making.onWarm(fraction);
    later(9);
    assert.equal(world.interiors.entering, box.host, `given up with ${fraction} of its picture ready`);
  }
  later(9);
  assert.equal(world.interiors.entering, box.host);
  later(2);
  assert.equal(world.interiors.entering, undefined, 'waited for although nothing of it changes any more');
});

for (const cancel of ['timeout', 'refused', 'gone']) {
  test(`aura entry ends on ${cancel} and a late answer cannot take the visitor inside`, async () => {
    const box = { ...block(-4, -20, true), loading: true };
    const { body, down, up, run, world, furnish } = await page([box]);
    body.reset(at(0, 0, -11.1));
    down('KeyW');
    run(0.2);
    assert.equal(world.interiors.entering, box.host);
    if (cancel !== 'timeout') up('KeyW');
    if (cancel === 'gone') world.entities.blocks.delete(box.host);
    else if (cancel === 'refused') box.loading = false;
    else if (cancel === 'timeout') world.time += 11;
    run(0.1);
    assert.equal(world.interiors.entering, undefined);
    up('KeyW');
    run(0.3);
    world.entities.blocks.set(box.host, box);
    const inside = await furnish(box);
    box.closed = false;
    run(1);
    assert.equal(inside.entered, 0);
  });
}

test('whoever comes down a mountain stays in the picture, and on gentle ground the camera looks just where they do', async () => {
  const one = await page(), { player, body, view, run } = one, country = raiseCountry();
  land.become(country);
  const bare = (x, z) => spread(country.high, 1024, 16, x, z);
  const go = (x, z, yaw) => {
    body.reset(at(x, 0, z));
    player.face(yaw, 0);
    // Whoever holds the view while the land comes is there at once.
    run(0.1);
    do land.follow(view.position, () => [], [], 0.1, body.position); while (!land.settled);
    run(3, { each: () => land.follow(view.position, () => [], [], 1 / 60, body.position) });
    const drawn = body.position.clone().setY(1 + land.rise(body.position.x, body.position.z));
    return drawn.project(view).y;
  };
  let steep = 0, gentle = 0;
  for (let x = 2000; x < 4000; x += 130) for (let z = -3900; z < 3900 && steep + gentle < 24; z += 390) for (const yaw of [0, 1.6, 3.1, 4.7]) {
    const behind = (bare(x + Math.sin(yaw) * 6, z + Math.cos(yaw) * 6) - bare(x, z)) / 6;
    if (behind > 0.65 && behind < 1 && steep < 12) {
      steep++;
      const high = go(x, z, yaw);
      assert.ok(high > -0.75 && high < 0.5, `${high} in the picture at ${x}, ${z}, ${yaw}, where it rises by ${behind}`);
    } else if (Math.abs(behind) < 0.15 && gentle < 12) {
      gentle++;
      go(x, z, yaw);
      near(new THREE.Euler().setFromQuaternion(view.quaternion, 'YXZ').x, 0, 1e-3, `the camera at ${x}, ${z}`);
    }
  }
  assert.ok(steep > 8 && gentle > 8, `${steep} steep and ${gentle} gentle`);
});

/** Somebody in the aircraft at 0,0 among these blocks, and what each picture of it has: how high, how fast, how far its nose is up in degrees, and where. */
async function pilot(blocks) {
  const one = await page(blocks, aircraft.ride);
  const { world, body, run } = one, rows = [];
  world.mounts.ride(true);
  run(0.5);
  const fly = (seconds, ...keys) => {
    rows.length = 0;
    for (const key of keys) one.down(key);
    run(seconds, { each: () => rows.push({ y: body.position.y, vy: body.velocity.y, speed: Math.hypot(body.velocity.x, body.velocity.z), nose: (body.riding.rear * 180) / Math.PI, x: body.position.x, z: body.position.z }) });
    for (const key of keys) one.up(key);
    return rows.slice();
  };
  return { ...one, fly };
}
/** The most that something changes from one picture to the next. */
const jumps = (rows, what) => rows.slice(1).reduce((most, row, i) => Math.max(most, Math.abs(row[what] - rows[i][what])), 0);
/** How often the nose turns round, a hundredth of a degree aside. */
const nods = (rows) => rows.slice(1).map((row, i) => row.nose - rows[i].nose).filter((by) => Math.abs(by) > 0.01).reduce(([many, was], by) => [many + (was * by < 0 ? 1 : 0), by], [0, 0])[0];

test('the aircraft comes down on a roof as softly as on the street, and goes from it again', async () => {
  const { fly, body } = await pilot([block(-4, -20, false, 9)]);
  fly(2.4, 'Space');
  fly(1.5, 'KeyW');
  fly(3);
  assert.ok(body.position.z < -12.5 && body.position.z > -19.5 && body.position.y > 12, `over the roof: ${body.position.toArray()}`);
  const down = fly(6, 'KeyC'), touched = down.findIndex(({ y }) => y < 9.001);
  const hard = Math.min(...down.slice(touched - 5, touched + 1).map(({ vy }) => vy));
  console.log('touches the roof at', (-hard).toFixed(2), 'm/s after', (touched / 60).toFixed(1), 's');
  assert.ok(body.grounded && !body.flying && hard > -0.8 && hard < -0.2, `${hard}`);
  near(body.position.y, 9, 2e-3, 'it stands on the roof');
  const again = fly(1.5, 'KeyW');
  assert.ok(body.flying && again.at(-1).y > 10 && jumps(again, 'y') < 0.08);
  // Over the edge it goes on at its height.
  fly(1.5, 'KeyW');
  assert.ok(body.position.z < -20.5 && body.position.y > 10 && Math.abs(body.velocity.y) < 0.2);
});

test('the aircraft stops at a wall without shaking, slides along it, and goes up it and over', async () => {
  const { fly, body, player } = await pilot([block(-4, -20, false, 9)]);
  fly(0.5, 'Space');
  fly(2, 'KeyW');
  const pressed = fly(3, 'KeyW');
  assert.ok(pressed.every(({ z, speed }) => Math.abs(z + 11.7) < 0.01 && speed < 0.5), `held at ${body.position.z}, ${jumps(pressed, 'z')}`);
  assert.ok(nods(pressed.slice(30)) <= 1 && Math.abs(pressed.at(-1).nose) < 3, `its nose: ${nods(pressed)} times, ${pressed.at(-1).nose}`);
  player.face(-Math.PI / 4, 0);
  const along = fly(2, 'KeyW');
  console.log('along the wall it gets to', along.at(-1).speed.toFixed(1), 'm/s in 2 s');
  assert.ok(along.at(-1).speed > 4 && along.at(-1).x > 2.5 && jumps(along, 'nose') < 1.2 && nods(along) <= 3, `${along.at(-1).speed} ${along.at(-1).x} ${jumps(along, 'nose')} ${nods(along)}`);
  const { fly: again, body: other } = await pilot([block(-4, -20, false, 9)]);
  again(2, 'KeyW');
  const over = again(3.5, 'KeyW', 'Space');
  assert.ok(other.position.z < -13 && other.position.y > 10 && over.every(({ y, z }) => y > 8.99 || z > -11.71), 'over the edge, and never in the wall');
});

test('under something that hangs over it the aircraft goes up to it, holds still there, and comes out from under it', async () => {
  const { world: { physics }, fly, body } = await pilot([]);
  const { P, sdk } = physics.realm, place = new P.PxTransform(P.PxIDENTITYEnum.PxIdentity), box = new P.PxBoxGeometry(5, 0.5, 5);
  place.p.y = 6.5;
  const slab = sdk.createRigidStatic(place), shape = physics.shape(box, Layers.environment);
  slab.attachShape(shape);
  shape.release();
  physics.scene.addActor(slab);
  fly(2, 'Space');
  const held = fly(2, 'Space');
  assert.ok(held.every(({ y, vy }) => Math.abs(y - 4.2) < 0.01 && Math.abs(vy) < 0.8), `under it at ${body.position.y}, ${Math.max(...held.map(({ vy }) => vy))}`);
  const out = fly(3, 'Space', 'KeyW');
  assert.ok(out.every(({ y, z }) => y < 4.21 || z < -5.2) && body.position.z < -6 && body.position.y > 6, `out at ${body.position.toArray()}`);
  assert.ok(jumps(out, 'y') < 0.13 && jumps(out, 'nose') < 1.2);
});
