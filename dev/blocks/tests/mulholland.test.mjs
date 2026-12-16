// Holds what stops the capybara and its camera to what the scene draws: the two are written down apart
// (capybara.js and scene.js), and a post that is moved in one must be moved in the other. And the animals of
// the others: one for each who is inside, which does what they do.
//
//   node --test dev/blocks/tests/mulholland.test.mjs
//
// Run after the workspace install, with the same Three as the engine.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hook = registerHooks({
  resolve(specifier, context, next) {
    // The scene is built with no page, and what the animals ask of the world is kept below for the tests to see.
    if (specifier === 'mv') return { url: 'data:text/javascript,export const {scene,world,audio,control,app}=globalThis.mv;', shortCircuit: true };
    if (/^three(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: new URL('../../../engine/package.json', import.meta.url).href });
    return next(specifier, context);
  },
});
// A canvas that takes every stroke and keeps none.
const pen = () => new Proxy({}, {
  get: (kept, key) => kept[key] ?? (/ImageData$/.test(key) ? (...a) => ({ data: new Uint8ClampedArray(4 * a.at(-2) * a.at(-1)) }) : () => ({ addColorStop() {} })),
  set: (kept, key, value) => { kept[key] = value; return true; },
});
globalThis.OffscreenCanvas ??= class { constructor(width, height) { Object.assign(this, { width, height }); } getContext() { return pen(); } };
const T = await import('three');
const { studio } = await import('../mulholland/studio.js');
const model = await import('../mulholland/scene.js');
/** The world as one visitor's copy has it: what it has set, sent and played, and what it listens for. */
const mv = globalThis.mv = {
  settings: {}, sent: [], played: [], heard: {}, hold: { held: true, player: { position: new T.Vector3(), yaw: 0 }, camera: new T.PerspectiveCamera() },
  scene: new T.Scene(),
  world: { isHost: false, me: 1, players: () => mv.inside, set: (settings) => Object.assign(mv.settings, settings) },
  audio: { buffer: ([samples]) => samples.length / 24000, play: (seconds, { gain }) => { mv.played.push({ seconds, gain }); return { stop() {} }; } },
  control: { take: () => mv.hold },
  app: { state: {}, on: (name, fn) => { mv.heard[name] = fn; }, send: (...what) => mv.sent.push(what) },
  inside: [],
};
const { BODY, capybara, pushOut, shut } = await import('../mulholland/capybara.js');
hook.deregister();

const GRAIN = 0.04, CELL = 0.3, [HALF_X, , HALF_Z] = model.size.map((side) => side / 2);
/** Every place on the skin of what is drawn in the box, up to `GRAIN` apart, from just over the ground to the camera's highest. */
const drawn = (() => {
  const scene = new T.Scene(), s = studio(scene, model.seed), points = [], seen = new Set();
  model.build(s);
  s.flush();
  const corners = [0, 1, 2].map(() => new T.Vector3());
  for (const mesh of scene.children) {
    if (!mesh.isMesh || mesh.material.transparent || mesh.material.fog === false) continue;
    const { position } = mesh.geometry.attributes, { array } = mesh.geometry.index ?? { array: Uint32Array.from({ length: position.count }, (_, i) => i) };
    for (let i = 0; i < array.length; i += 3) {
      const [a, b, c] = corners.map((corner, k) => corner.fromBufferAttribute(position, array[i + k]));
      const low = (k) => Math.min(a[k], b[k], c[k]), high = (k) => Math.max(a[k], b[k], c[k]);
      if (low('x') > HALF_X || high('x') < -HALF_X || low('z') > HALF_Z || high('z') < -HALF_Z || low('y') > 4.3 || high('y') < 0.05) continue;
      const n = Math.ceil(Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c)) / GRAIN);
      for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
        const [x, y, z] = ['x', 'y', 'z'].map((k) => a[k] + (b[k] - a[k]) * u / n + (c[k] - a[k]) * v / n);
        const key = [x, y, z].map((p) => Math.round(p / GRAIN)).join();
        if (y < 0.05 || y > 4.3 || Math.abs(x) > HALF_X || Math.abs(z) > HALF_Z || seen.has(key)) continue;
        seen.add(key);
        points.push([x, y, z]);
      }
    }
  }
  return points;
})();

test('wherever the capybara may stand, it stands in nothing that is drawn', () => {
  // What is as high as its back or lower and in front of the rail. Behind the rail it wades through the scrub.
  const cells = new Map(), cell = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
  for (const point of drawn) {
    if (point[1] > 0.8 || point[2] < -6.6) continue;
    const key = cell(point[0], point[2]);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(point);
  }
  assert.ok(cells.size > 100, 'the scene draws a car, trunks, a pole and a rail');
  const at = new T.Vector3();
  let stood = 0, worst = { deep: 0 };
  for (const key of cells.keys()) {
    const [i, j] = key.split(',').map(Number);
    // From beside and from over each solid thing it is pushed to where it may stand, whichever way it faces.
    for (const [dx, dz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [2, 2], [-2, 2]]) for (let a = 0; a < 8; a++) {
      const yaw = a / 8 * Math.PI * 2 + 0.1;
      at.set((i + 0.5 + dx) * CELL, 0, (j + 0.5 + dz) * CELL);
      if (!pushOut(at, yaw, 1)) continue;
      stood++;
      for (const [back, r] of BODY) {
        const x = at.x + Math.sin(yaw) * back, z = at.z + Math.cos(yaw) * back;
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const [px, py, pz] of cells.get(cell(x + u * CELL, z + v * CELL)) ?? []) {
          const deep = r - Math.hypot(px - x, pz - z);
          if (deep > worst.deep) worst = { deep, body: [x, z], drawn: [px, py, pz] };
        }
      }
    }
  }
  assert.ok(stood > 2000, `it stood ${stood} times`);
  assert.ok(worst.deep < 0.015, `it stands ${worst.deep.toFixed(3)} m deep in what is drawn at ${worst.drawn?.map((p) => p.toFixed(2))}`);
});

test('the camera may be nowhere on what is drawn', () => {
  // The lowest leaves hang a little into the highest the camera goes. They do it no harm.
  const free = drawn.filter(([x, y, z]) => y > 0.24 && y < 3.8 && !shut({ x, y, z }));
  assert.ok(drawn.length > 10000);
  assert.deepEqual(free.slice(0, 5).map((point) => point.map((p) => +p.toFixed(2))), [], `${free.length} places`);
});

test('everybody else inside is an animal of their own, which stands, walks, sits, purrs and goes as they do', () => {
  const animal = capybara(), animals = () => mv.scene.children.filter((one) => one.isGroup && one.visible);
  const near = (one, [x, , z]) => Math.hypot(one.position.x - x, one.position.z - z) < 1e-6;
  const person = (id, position, pose = 0) => { mv.app.state = { pose: { ...mv.app.state.pose, [id]: pose } }; return { id, position, head: { position: [position[0], 1.6, position[2]], rotation: [0, 0, 0, 1] }, hands: [null, null] }; };
  let time = 0, pressed = '';
  const frames = (count, others) => {
    for (let n = 0; n < count; n++) {
      time += 1 / 60;
      animal.frame({
        delta: 1 / 60, time, others: typeof others === 'function' ? others(n / 60) : others,
        me: { position: [0, 0, 2], velocity: [0, 0, 0], head: { position: [0, 1.6, 2], rotation: [0, 0, 0, 1] }, ray: { origin: [0, 1.6, 2], direction: [0, 0, -1] } },
        input: { move: [0, 0], down: () => false, pressed: (code) => n === 0 && code === pressed },
      });
    }
  };
  animal.init();
  assert.equal(mv.settings.people, false, 'the page draws nobody whom the block draws');
  animal.enter();
  frames(30, []);
  assert.equal(animals().length, 1, 'alone there is the visitor\'s own');

  frames(30, [person(2, [3, 0, 2]), person(3, [-3, 0, 5], 1)]);
  const [own, two, three] = animals();
  assert.ok(near(two, [3, 0, 2]) && near(three, [-3, 0, 5]), 'each is where its visitor stands');
  const shapes = (root) => { const all = []; root.traverse(({ geometry }) => geometry && all.push(geometry)); return all; };
  assert.deepEqual(shapes(two).map((one, n) => one === shapes(own)[n]), shapes(own).map(() => true), 'and is made of the shapes of the first');
  const tilt = (root) => root.children[0].rotation.x;
  assert.ok(tilt(three) > 0.5 && Math.abs(tilt(two)) < 0.1, 'who sat before this visitor came sits from the first picture on');
  assert.ok(tilt(own) < 0.1);

  // It walks: its feet come off the ground in turn, and each that stands stays where it is.
  const lifts = new Set();
  const feet = two.children.filter(({ position, geometry }) => geometry && position.y < 0.01 && position.x !== 0);
  assert.equal(feet.length, 4);
  frames(90, (t) => { feet.forEach((foot, n) => foot.position.y > 0.02 && lifts.add(n)); return [person(2, [3, 0, 2 - 1.6 * t]), person(3, [-3, 0, 5], 0)]; });
  assert.equal(lifts.size, 4, 'every foot was lifted');
  assert.ok(Math.abs(tilt(three)) < 0.1, 'and the other stood up');

  // The visitor sits down: the others are told, and the purr is sent. One of somebody else's is as loud as it is near.
  pressed = 'KeyE';
  frames(60, [person(2, [1.5, 0, 2]), person(3, [-5, 0, 5])]);
  // Nobody answers here, so what it does is said once more after half a second.
  assert.deepEqual(mv.sent, [['purr'], ['pose', 1], ['pose', 1]]);
  mv.app.state = { pose: { ...mv.app.state.pose, 1: 1 } };
  pressed = '';
  frames(60, [person(2, [1.5, 0, 2]), person(3, [-5, 0, 5])]);
  assert.equal(mv.sent.length, 3, 'and no more once the host half has it');
  const purrs = () => mv.played.filter(({ seconds }) => seconds === 0.75).map(({ gain }) => gain);
  const before = purrs().length;
  for (const id of [2, 3, 77]) mv.heard.purr(id, 0);
  const [close, far, ...more] = purrs().slice(before);
  assert.ok(close > far && far > 0 && more.length === 0, `heard ${close} and ${far}, and nothing of who is not there`);

  frames(1, [person(3, [-5, 0, 5])]);
  assert.equal(animals().length, 2, 'whoever goes takes their animal along');
  // Whoever took themselves back is for the others an animal that stands where they do.
  mv.hold.held = false;
  frames(30, [person(3, [-5, 0, 5])]);
  assert.deepEqual(mv.sent.at(-1), ['pose', 0]);
  animal.leave();
  assert.equal(animals().length, 0);

  // Where no host half runs nobody is welcomed: it sits and purrs for its own visitor, and sends nothing.
  mv.hold.held = true; mv.world.me = 0; mv.sent.length = 0;
  animal.enter();
  pressed = 'KeyE';
  const heard = purrs().length;
  frames(60, []);
  assert.ok(tilt(own) > 0.5 && purrs().length === heard + 1);
  assert.deepEqual(mv.sent, []);
  animal.leave();
  mv.world.me = 1;
});

test('a picture that comes late makes nobody run who walks', () => {
  const animal = capybara(), walked = [];
  mv.app.state = {}; mv.hold.held = true;
  animal.init(); animal.enter();
  for (let n = 0, time = 0; n < 120; n++) {
    // Half a second without a picture. A frame says a tenth of a second at most.
    const late = n === 60 ? 0.5 : 1 / 60;
    time += late;
    animal.frame({
      delta: Math.min(0.1, late), time, others: [{ id: 8, position: [3, 0, 4 - 1.6 * time], head: { position: [3, 1.6, 4 - 1.6 * time], rotation: [0, 0, 0, 1] }, hands: [null, null] }],
      me: { position: [0, 0, 2], velocity: [0, 0, 0], head: { position: [0, 1.6, 2], rotation: [0, 0, 0, 1] }, ray: { origin: [0, 1.6, 2], direction: [0, 0, -1] } },
      input: { move: [0, 0], down: () => false, pressed: () => false },
    });
    const root = mv.scene.children.find((one) => one.isGroup && one.visible && one.position.x === 3);
    walked.push(Math.abs(root.children[0].rotation.x));
  }
  assert.ok(Math.max(...walked) < 0.02, `its back went up and down by ${Math.max(...walked)}, as in a gallop`);
  animal.leave();
});

test('whoever flies paddles in the air for as long as they like, and whoever falls from there lands on their feet', () => {
  const animal = capybara(), still = { id: 7, head: { position: [3, 9.6, 2], rotation: [0, 0, 0, 1] }, hands: [null, null] };
  let time = 0;
  const frames = (count, height, seen = () => {}) => {
    for (let n = 0; n < count; n++) {
      time += 1 / 60;
      animal.frame({
        delta: 1 / 60, time, others: [{ ...still, position: [3, height(n / 60), 2] }],
        me: { position: [0, 0, 2], velocity: [0, 0, 0], head: { position: [0, 1.6, 2], rotation: [0, 0, 0, 1] }, ray: { origin: [0, 1.6, 2], direction: [0, 0, -1] } },
        input: { move: [0, 0], down: () => false, pressed: () => false },
      });
      seen(mv.scene.children.find((one) => one.isGroup && one.visible && one.position.x === 3));
    }
  };
  const trunk = (root) => root.children[0].position.y, flat = (root) => Math.abs(root.children[0].rotation.x) < 0.02;
  const feet = (root) => root.children.filter(({ name, geometry, position }) => geometry && name === '' && position.x !== 0 && position.y < trunk(root) - 0.2);
  mv.app.state = {}; mv.hold.held = true;
  animal.init(); animal.enter();

  // Seen for the first time up there, and a minute later: it is where they are, level, and its legs go round.
  frames(1, () => 8, (root) => assert.ok(flat(root) && Math.abs(trunk(root) - 8.385) < 0.05, 'at once where they are'));
  frames(3600, () => 8);
  const lows = new Set(), ways = [];
  frames(180, () => 8, (root) => {
    assert.ok(flat(root) && Math.abs(trunk(root) - 8.385) < 0.05);
    const all = feet(root);
    assert.equal(all.length, 4);
    all.forEach((foot, n) => { if (all.every((other) => foot.position.y <= other.position.y)) lows.add(n); });
    ways.push(all[0].position.z);
  });
  assert.equal(lows.size, 4, 'each foot is the lowest in turn');
  assert.ok(Math.max(...ways) - Math.min(...ways) > 0.15);

  // It drops like a stone, and its trunk gives way and stays over the ground.
  let low = 1;
  frames(120, (t) => Math.max(0, 8 - 10 * t * t), (root) => { low = Math.min(low, trunk(root)); });
  assert.ok(low > 0.2 && low < 0.38, `the trunk came down to ${low}`);
  animal.leave();

  // A visitor who comes in through the top themselves falls on from where they came in.
  animal.enter();
  const heights = [];
  for (let n = 0; n < 180; n++) {
    time += 1 / 60;
    animal.frame({
      delta: 1 / 60, time, others: [],
      me: { position: [0, 12, 2], velocity: [0, -5, 0], head: { position: [0, 13.6, 2], rotation: [0, 0, 0, 1] }, ray: { origin: [0, 13.6, 2], direction: [0, 0, -1] } },
      input: { move: [0, 0], down: () => false, pressed: () => false },
    });
    heights.push(mv.hold.player.position.y);
  }
  assert.ok(heights[0] > 11.5 && heights.every((y, n) => n === 0 || y <= heights[n - 1]) && heights.at(-1) === 0);
  animal.leave();
});

test('the host half keeps who sits and who lies, of those inside alone, and passes a purr on, one at a time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mv.world.isHost = true; mv.app.state = {}; mv.sent.length = 0; mv.heard = {};
  capybara().init();
  mv.inside = [{ id: 4 }, { id: 5 }];
  for (const [pose, from] of [[1, 4], [2, 5], [1, 6], ['x'.repeat(4000), 4]]) mv.heard.pose(pose, from);
  assert.deepEqual(mv.app.state, { pose: { 5: 2 } }, 'not of who is outside, and nothing that is no pose');
  mv.heard.leave(5);
  assert.deepEqual(mv.app.state, { pose: {} });
  mv.heard.purr(undefined, 4); mv.heard.purr(undefined, 6);
  assert.deepEqual(mv.sent, [['purr', 4]]);

  // One who asks in every frame is heard no more often than a purr is long, also when they go out and in, and keeps nobody else from it.
  mv.sent.length = 0;
  mv.inside = [{ id: 4 }, { id: 5 }];
  for (let n = 0; n < 70; n++) {
    mv.heard.purr(undefined, 4);
    if (n === 20) mv.heard.purr(undefined, 5);
    if (n % 10 === 5) mv.heard.leave(4);
    t.mock.timers.tick(50);
  }
  assert.deepEqual(mv.sent.map(([, who]) => who), [4, 5, 4, 4, 4], 'in the 3.5 s since the one before them');
  mv.world.isHost = false;
});
