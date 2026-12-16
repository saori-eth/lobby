// What the person asks for (../systems/Controls.ts), what becomes of it and where the camera is
// (../systems/Player.ts), with their body among blocks (../player/PlayerBody.ts, ../systems/Physics.ts) and
// the picture going from the street to the inside of one (../systems/Interiors.ts). The page is played by a
// few objects that hear events, and the inside of a block by one that draws nothing. Run it with `node --test 'engine/tests/*.test.mjs'`.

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

const { Avatars } = await import('../systems/Avatars.ts');
const { Controls } = await import('../systems/Controls.ts');
const { Interiors } = await import('../systems/Interiors.ts');
const { Physics } = await import('../systems/Physics.ts');
const { Player } = await import('../systems/Player.ts');

const at = (x, y, z) => new THREE.Vector3(x, y, z);
const near = (found, expected, within, said = 'a number') => assert.ok(Math.abs(found - expected) <= within, `${said}: ${found}, not ${expected}`);
const say = (to, type, given) => {
  const event = Object.assign(new Event(type, { cancelable: true }), given);
  to.dispatchEvent(event);
  return event;
};

/** A page with these blocks nearby, and the person at 0,0. */
function page(blocks = []) {
  const [canvas, stick, jump, button, wave] = Array.from({ length: 5 }, () => new Element());
  const parts = { stick, jump, wave, view: button };
  const window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false }) });
  const document = Object.assign(new EventTarget(), { body: new Element(), activeElement: null, pointerLockElement: null, hidden: false, hasFocus: () => true, getElementById: (id) => parts[id] ?? null });
  Object.assign(globalThis, { window, document });
  const rig = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 2000);
  rig.add(camera);
  const world = {
    time: 0,
    graphics: {
      rig, camera, view: camera.clone(), scene: new THREE.Scene(), on() {},
      renderer: { domElement: canvas, shadowMap: {}, getPixelRatio: () => 1, getRenderTarget: () => null, getClearColor: (color) => color, getClearAlpha: () => 1 },
    },
    network: { on() {}, setPose(pose) { world.pose = pose.slice(); } },
    blocks: {
      list: () => blocks,
      at: ({ x, y, z }) => blocks.find(({ min, size }) => x >= min.x && x < min.x + size.x && z >= min.z && z < min.z + size.z && y >= 0 && y < size.y) ?? null,
    },
    programs: { closed: ({ closed }) => (closed ? 'It is closed' : null), knows: () => false },
  };
  world.physics = new Physics(world);
  world.controls = new Controls(world);
  world.player = new Player(world);
  world.avatars = new Avatars(world);
  world.interiors = new Interiors(world);
  world.controls.init({});
  world.player.init({});
  world.interiors.start();
  world.player.identify('ab'.repeat(32));
  const { controls, interiors, player } = world;
  const key = (type) => (code, given = {}) => say(window, type, { code, key: code, repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...given });
  /** Goes on for `seconds` at `rate` ticks a second. `meanwhile` is whoever moves the rig after the player has. */
  const run = (seconds, { rate = 60, each, meanwhile } = {}) => {
    for (let tick = 0; tick < Math.round(seconds * rate); tick += 1) {
      const delta = 1 / rate;
      clock += 1000 * delta;
      world.time += delta;
      controls.update();
      player.update(delta);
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
    world, canvas, jump, button, controls, player, body: player.body, view: world.graphics.view, window, document, run, finger,
    down: key('keydown'), up: key('keyup'),
    /** Gives a block an inside that is ready, and what it is: `flies` and `asks` are its program's to say. */
    async furnish(block) {
      const [scene, people, known] = [new THREE.Scene(), new THREE.Group(), new THREE.Group()];
      scene.add(people.add(known));
      const inside = { scene, people, known, flies: true, asks: null, entered: 0, update() {}, render() {}, resize() {}, enter() { inside.entered += 1; }, leave() {}, give(given) { inside.given = given; }, asked: () => inside.asks, silent: () => false, dispose() {} };
      interiors.hold(block, { create: async () => inside, stop() {} });
      while (interiors.state(block.host) === 'starting') await null;
      return inside;
    },
    /** Where the camera is, seen from the person: to their right, up, and behind them. */
    seen: () => world.graphics.view.position.clone().sub(player.body.position).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -player.body.yaw),
    /** Whether the person sees themselves: their avatar is in the scene that is drawn, with nothing above it hidden. */
    shown() {
      let part = player.avatar.object;
      for (; part.parent; part = part.parent) if (!part.visible) return false;
      return part === (interiors.of(interiors.drawn)?.scene ?? world.graphics.scene);
    },
  };
}
const block = (x, z, closed = false, y = 5) => ({ host: `${x},${z}`, owner: 'cd'.repeat(32), visit: 'visiting', min: { x, z }, size: { x: 8, y, z: 8 }, closed });
const stands = ({ seen }, expected, said) => seen().toArray().forEach((found, axis) => near(found, expected[axis], 0.01, said));

test('the camera is behind the right shoulder from the start, and the person alone takes it nearer', () => {
  const one = page();
  const { player, button, canvas, down, run } = one;
  one.world.player.postUpdate(0);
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
  down('KeyQ');
  run(2);
  assert.equal(one.shown(), true);
  stands(one, [-0.75, 1.44, -6], 'looking back');
});

test('it is drawn in the third person at every pitch, beside every wall and above the ground', () => {
  const box = block(0, 0);
  const one = page([box]);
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
          assert.equal(world.blocks.at(position), null, `the camera is in the block from ${x},${z} at ${yaw},${pitch}`);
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
  near(view.position.y, 0.06, 1e-6, 'close to the ground');
});

test('what is in its way brings it in at once, and it goes out again at 8 a second whatever the frames', () => {
  for (const rate of [30, 60, 144]) {
    const one = page([block(-4, 10)]);
    const { body, run } = one;
    body.reset(at(0, 0, 8));
    run(1 / rate, { rate });
    near(one.seen().z, 1.8, 1e-9, 'before the wall');
    body.reset(at(0, 0, -20));
    run(0.5, { rate });
    near(one.seen().z, 6 - 4.2 * Math.exp(-4), 1e-6, `after half a second at ${rate}`);
  }
});

test('the view goes to another claim from where it was, and eases back from wherever that one left it', () => {
  const one = page();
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
  assert.deepEqual([view.position.toArray(), view.fov], [home.toArray(), 70]);
  // Walking off meanwhile, it keeps pace and only the gap it was left with fades.
  other.camera.write = true;
  run(1 / 60);
  other.camera.write = false;
  run(1, { meanwhile: () => (body.position.x += 0.1) });
  stands(one, [0.75, 1.44, 6], 'after a walk');
});

test('whoever is above has the keys and the body, and the person goes on with what is still down', () => {
  const one = page();
  const { controls, body, player, canvas, down, up, run } = one;
  const heard = [];
  const other = controls.bind({ priority: 1, onKeyDown: (code) => other.camera.write && Boolean(heard.push(code)), onZoom: () => other.camera.write });
  down('KeyW');
  run(1);
  near(body.velocity.z, -8.7, 1e-3, 'ahead');
  other.camera.write = true;
  const from = body.position.clone();
  assert.ok(down('Tab').defaultPrevented);
  for (const code of ['KeyF', 'KeyV', 'Space', 'KeyE']) down(code);
  say(canvas, 'wheel', { deltaY: -9999 });
  run(0.5);
  assert.deepEqual(heard, ['Tab', 'KeyF', 'KeyV', 'Space', 'KeyE']);
  assert.ok(['KeyW', 'Tab', 'KeyF', 'Space'].every((code) => controls.given.keys.has(code)), `it is given ${[...controls.given.keys]}`);
  assert.deepEqual([controls.given.move, body.position.toArray(), body.flying, player.distance], [[0, 1], from.toArray(), false, 6]);
  up('Space');
  other.camera.write = false;
  body.stop();
  run(1);
  near(body.velocity.z, -8.7, 1e-3, 'ahead again');
  up('KeyW');
  run(1);
  assert.equal(body.velocity.length(), 0);
});

test('the keys jump, fly, rise, sink and crouch, and a tap shorter than a tick counts', () => {
  const one = page();
  const { body, world, down, up, run } = one;
  let top = 0;
  down('Space');
  up('Space');
  run(1, { each: () => (top = Math.max(top, body.position.y)) });
  near(top, 1.5, 0.01, 'a jump');
  assert.equal(body.position.y, 0);
  down('KeyC');
  run(1);
  near(world.graphics.camera.position.y, 1.12, 0.01, 'crouched');
  up('KeyC');
  down('Space');
  run(0.3);
  down('KeyF');
  run(1);
  assert.ok(body.flying && body.position.y > 8, `flying at ${body.position.y}`);
  up('Space');
  down('KeyC');
  const { y } = body.position;
  run(0.5);
  assert.ok(body.position.y < y - 2);
  near(world.graphics.camera.position.y, 1.6, 0.01, 'nobody crouches in the air');
  up('KeyC');
  // A shortcut in between does not end a climb, as it does not end a walk.
  down('Space');
  down('ControlLeft', { ctrlKey: true });
  up('ControlLeft');
  run(0.5);
  assert.ok(body.velocity.y > 8, `rising at ${body.velocity.y}`);
  up('Space');
  down('KeyF');
  run(3);
  assert.deepEqual([body.flying, body.grounded, body.position.y], [false, true, 0]);
  near(world.pose[7], 1.6, 1e-3, 'the head in the pose');
});

test('what is typed, what goes with ctrl, and what was down when the page lost the focus move nobody', () => {
  const { controls, body, window, document, canvas, down, run } = page();
  document.activeElement = Object.assign(new Element(), { field: true });
  for (const code of ['KeyW', 'Space', 'KeyF']) assert.equal(down(code).defaultPrevented, false);
  document.activeElement = null;
  for (const code of ['KeyW', 'KeyF', 'KeyV']) down(code, { ctrlKey: true });
  run(0.5);
  assert.deepEqual([body.position.toArray(), body.flying, controls.given.keys.size], [[0, 0, 0], false, 0]);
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

test('the touch button is Space, and twice within 0.4 s it starts or stops flying', () => {
  const { controls, body, jump, finger, run } = page();
  const tap = (after) => {
    finger('pointerdown', 7, 0, 0, jump);
    run(0.05);
    finger('pointerup', 7, 0, 0, jump);
    run(after);
  };
  tap(1.5);
  assert.deepEqual([body.flying, body.position.y], [false, 0]);
  tap(0.45);
  tap(0);
  assert.equal(body.flying, false);
  run(1.5);
  tap(0.1);
  tap(0);
  assert.equal(body.flying, true);
  finger('pointerdown', 7, 0, 0, jump);
  run(1);
  assert.ok(body.position.y > 6 && controls.given.keys.has('Space'));
  finger('pointerup', 7, 0, 0, jump);
  tap(0.1);
  tap(2);
  assert.deepEqual([body.flying, body.position.y], [false, 0]);
  // Whoever is above keeps it, and the second tap with it.
  const other = controls.bind({ priority: 1, onKeyDown: () => true });
  other.camera.write = true;
  tap(0.1);
  tap(0);
  other.camera.write = false;
  run(0.1);
  assert.equal(body.flying, false);
});

test('one finger steers, another turns the view, and two beside the stick pinch', () => {
  const { player, controls, body, finger, run } = page();
  finger('pointerdown', 1, 100, 100);
  finger('pointermove', 1, 100, 85);
  run(1);
  assert.ok(body.velocity.z < -1 && body.velocity.z > -8, `a stick pushed half way glides at ${body.velocity.z}`);
  finger('pointermove', 1, 100, 20);
  finger('pointerdown', 2, 500, 300);
  finger('pointermove', 2, 400, 300);
  run(1);
  near(body.yaw, 0.5, 1e-9, 'turned');
  near(body.velocity.length(), 21.6, 0.01, 'at its edge');
  finger('pointerdown', 3, 500, 300);
  finger('pointermove', 3, 450, 300);
  run(1 / 60);
  near(player.distance, 8, 1e-9, 'pinched together');
  near(body.yaw, 0.5, 1e-9, 'two fingers turn nothing');
  for (const id of [1, 2, 3]) finger('pointerup', id, 0, 0);
  run(1);
  assert.deepEqual([body.velocity.length(), controls.given.move], [0, [0, 0]]);
});

test('whoever flies onto a closed block stands on it, and drops in and walks when it opens', () => {
  const roof = block(-4, -20, true);
  const one = page([roof]);
  const { body, player, down, up, run } = one;
  body.toggleFlying(true);
  body.reset(at(0, 9, -16));
  down('KeyC');
  run(2);
  assert.equal(body.position.y, 5);
  down('KeyF');
  up('KeyC');
  run(1);
  assert.deepEqual([body.grounded, body.position.y, one.shown()], [true, 5, true]);
  down('KeyF');
  roof.closed = false;
  run(0.1);
  down('KeyF');
  run(2);
  assert.deepEqual([body.flying, body.grounded, body.position.y, one.shown()], [false, true, 0, true]);
  // The wall is four metres behind them.
  stands(one, [0.75, 1.44, 3.8], 'inside');
});

test('running, jumping, flying and the third person go on through the open sides of a block, and the picture is not cut', async () => {
  const box = block(-4, -20);
  const ways = {
    'in, through and out': [[0, 0, -2], 0, 0, ['KeyW']],
    'as fast as one runs': [[0, 0, 6], 0, 0, ['KeyW', 'ShiftLeft']],
    backwards: [[0, 0, -2], Math.PI, 0, ['KeyS']],
    'in a jump': [[-14, 0, -16], -Math.PI / 2, 0, ['KeyW', 'Space']],
    'in flight': [[0, 2, 6], 0, 0, ['KeyF', 'KeyW', 'ShiftLeft']],
    'through the top, head first': [[0, 12, -15], 0, -1.4, ['KeyF', 'KeyW']],
    'and out of it': [[0, 0, -15], 0, 1.4, ['KeyF', 'KeyW']],
    'up backwards': [[0, 0, -15], 0, -1.4, ['KeyF', 'KeyS']],
  };
  for (const [name, [from, yaw, pitch, keys]] of Object.entries(ways)) {
    for (const [rate, furnished] of [[30, true], [60, true], [60, false], [144, true]]) {
      const one = page([box]);
      if (furnished) await one.furnish(box);
      const { body, player, view, world, down, run } = one;
      body.reset(at(...from));
      if (from[1] > 0) body.toggleFlying(true);
      player.face(yaw, pitch);
      run(1, { rate });
      for (const code of keys) if (code !== 'KeyF' || !body.flying) down(code);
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
        within.add(world.blocks.at(body.position) !== null);
        assert.equal(world.blocks.at(view.position), world.blocks.at(pivot()), `${name} at ${rate}: the camera and the person are on two sides of a wall`);
        assert.equal(world.graphics.covered, furnished && world.blocks.at(pivot()) !== null, `${name} at ${rate}: the picture is of the other side`);
        assert.equal(one.shown(), true);
      } });
      assert.deepEqual([...within].length, 2, `${name}: they went through no wall`);
      assert.equal(body.flying, keys.includes('KeyF'));
    }
  }
});

test('whoever presses against a wall as it opens, or starts close to one, has the camera with them once they are through', async () => {
  for (const [closed, from] of [[true, 0.3], [false, 0.4], [false, 0.8]]) {
    for (const distance of [6, 18]) {
      const box = block(-4, -20, closed);
      const one = page([box]);
      const { body, player, world, down, run } = one;
      if (!closed) await one.furnish(box);
      player.distance = distance;
      body.reset(at(0, 0, -12 + from));
      run(3);
      down('KeyW');
      if (closed) {
        run(0.5);
        near(body.position.z, -11.7, 1e-6, 'at the wall');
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
  const one = page([box]);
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
    assert.equal(world.blocks.at(view.position) !== null, z < -12, `at ${z} the camera is on the other side`);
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
    const one = page([box]);
    const { body, world, down, up, run } = one;
    const inside = await one.furnish(box);
    inside.asks = { player: { position: [0, 0, 0], yaw: 0 }, view: { position: [0, 0.5, 1], rotation: [0, 0, 0, 1], fov: 60 } };
    body.reset(at(0, 0, -16));
    run(0.1);
    assert.equal(world.interiors.steering, true);
    down('Escape');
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
    run(1);
    assert.equal(world.graphics.covered, false);
    up('Space');
    down('KeyC');
    run(1);
    assert.equal(world.interiors.steering, true);
  }
});

test('a program may walk its visitor along the wall, and has let them go once they are 0.3 m past it', async () => {
  const box = block(-4, -20);
  const one = page([box]);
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
  const one = page([box]);
  const inside = await one.furnish(box);
  inside.known.visible = false;
  one.body.reset(at(0, 0, -16));
  one.run(1);
  assert.deepEqual([one.world.graphics.covered, one.shown()], [true, true]);
});

test('where a block forbids flight one stops flying, falls, and jumps as ever', async () => {
  const box = { ...block(-4, -4), size: { x: 8, y: 60, z: 8 } };
  const { furnish, body, controls, down, up, run } = page([box]);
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
  assert.equal(body.position.y, 0);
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
