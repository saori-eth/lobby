// The starter: an empty room with a grid of light on every side, waiting for what somebody imagines in it, and in
// it a plinth and a ball. From the street it is the same place: black glass with the grid around it, its lamp in
// the roof. It fits itself to any size from 6 x 4 x 6 m to 60 x 64 x 60 m. CHANGE marks where one's own block goes.
//
// A block is seen twice. `outside` draws what people see from the street: solids, drawn once. `init` and
// `frame` are the inside, a three.js scene of its own. Visitors can enter from any side. For an enclosed
// room, set an indoor spawn point (ENTRY AND EXIT in program.d.ts). Both views show the same place, so
// what they share is worked out once in `measure`. The room's light and surfaces are in ./room.js and ./light.js.
//
// What the inside draws is solid to people (PHYSICS in program.d.ts): they stand on the floor and climb onto the
// plinth. What they are to walk through says `userData.passable = true`, as the room's walls and ceiling do, since
// people come in through them. The ball is a body of the program's own physics: it rolls and bounces, and a
// capsule that follows the visitor's feet lets them kick it.

// Lengths are metres and +Y is up. The origin is the middle of the floor of the block's box, and what
// `outside` draws has to stay in the box. `mv-host --api` prints everything a program may do.
import * as THREE from 'three';
import { scene, world, physics } from 'mv';
import { buildRoom } from './room.js';

// The side facing the owner at placement: '+z', '-z', '+x' or '-x'. Use it to orient features
// like a sign. It has no effect on where visitors enter.
const FRONT = '+z';

// CHANGE the colour of the lines, from the street and within.
const LINE = 0xffc478;

// The outside is kept in steps of 1/256 m. What is measured in these steps lies on that grid, and so in the box.
const STEP = 1 / 64;
const snap = (value) => Math.round(value / STEP) * STEP;

/** The room's size, which ends a little inside the box, its panels along x, y and z, and half the lamp's width and depth. */
function measure([x, y, z]) {
  const size = [x - 2 * STEP, y - STEP, z - 2 * STEP], pitch = Math.max(1, Math.max(x, y, z) / 16);
  const cells = size.map((side) => Math.max(2, Math.round(side / pitch)));
  const lamp = [0, 2].map((i) => ((Math.max(1, Math.round(cells[i] / 6)) + (cells[i] % 2) / 2) * size[i]) / cells[i]);
  return { size, cells, lamp };
}

// ---- the outside ----

const GLASS = 0x0b0d12;
/** So much of a line's light, on what is dark by itself: the ground, or the glass with the night in it. */
const light = (part, on = [0, 0, 0]) => [16, 8, 0].reduce((colour, bits, i) => colour * 256 + Math.round(Math.min(255, on[i] + part * ((LINE >> bits) & 255))), 0);

// What everybody sees from the street. It has to come out the same on every machine: no Math.random(),
// no clock, and nothing of `three` or `mv` in here. CHANGE it together with the inside.
//
// From afar, people see a preview of up to 36 solids on a grid of 31 steps along each side of the box.
// Align large shapes to that grid so they stay put as people approach. The host refuses an exterior
// over 16,384 compressed bytes. Run mv-host validate to check.
export function outside(mesh, block) {
  const { lamp } = measure(block.size), [w, h, d] = block.size, STEPS = 31;
  const [X, Z] = [(14.5 / STEPS) * w, (14.5 / STEPS) * d];          // half the body's width and depth
  const thin = snap(0.035 + 0.001 * Math.max(w, h, d)), out = STEP; // how thick a line is, and how far it stands out
  const foot = 8 * STEP, top = h - thin / 2 - STEP;

  // The body stands on a line of light, a little back from its sides.
  mesh.box(0, (foot + top) / 2, 0, 2 * X, top - foot, 2 * Z, GLASS, 'glass');
  mesh.box(0, foot / 2 + STEP, 0, 2 * X - 10 * STEP, foot, 2 * Z - 10 * STEP, light(1), 'emissive');

  // The places of the lines along a side, from its middle: as close as the grid has them, but not under 1.3 m.
  const along = (side) => { const pitch = [3, 5, 7].find((n) => (n * side) / STEPS >= 1.3) ?? 7; return [0, 1, -1, 2, -2, 3, -3, 4, -4].map((n) => n * pitch).filter((n) => Math.abs(n) < 14).map((n) => (n * side) / STEPS); };
  const xs = along(w), zs = along(d), floors = Math.min(6, Math.max(2, Math.round(h / Math.abs(xs[1]))));
  const ys = Array.from({ length: floors - 1 }, (_, n) => (Math.round(((n + 1) * STEPS) / floors) * h) / STEPS);
  const dim = (y) => 1 - 0.6 * (y / h) ** 0.8;                      // the lines are dimmer the higher they are

  // Each line is the edge of a thin plate that goes through the whole body, and so runs all around it.
  for (const x of xs) mesh.box(x, (foot + top) / 2, 0, thin, top - foot + out, 2 * (Z + out), light(0.72), 'emissive');
  for (const z of zs) mesh.box(0, (foot + top) / 2, z, 2 * (X + out), top - foot + out, thin, light(0.72), 'emissive');
  for (const y of ys) mesh.box(0, y, 0, 2 * (X + out), thin, 2 * (Z + out), light(dim(y)), 'emissive');
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) mesh.beam([s * X, foot, t * Z], [s * X, top, t * Z], thin, thin, light(0.85), 'emissive');
    mesh.beam([-X, top, s * Z], [X, top, s * Z], thin, thin, light(0.5), 'emissive');
    mesh.beam([s * X, top, -Z], [s * X, top, Z], thin, thin, light(0.5), 'emissive');
  }
  // The lamp of the room, seen through the roof.
  mesh.box(0, top, 0, 2 * lamp[0], 3 * STEP, 2 * lamp[1], 0xe9eef6, 'emissive');

  // What the lines throw on the glass beside them, the wider the paler: strips laid on each side, too narrow and flat to be in the preview.
  const wider = Math.min(1, Math.min(w, h, d) / 8), night = (y) => [23, 30, 43].map((c, i) => c - (y / h) * [11, 14, 18][i]);
  [[0.4, 0.035], [0.22, 0.09], [0.11, 0.22]].forEach(([wide, part], n) => {
    const half = (wide * wider) / 2, off = (n + 1) / 512;
    for (const side of [-1, 1]) for (const front of [true, false]) {
      const reach = front ? X : Z;
      const strip = (a, b, low, high, strength) => {
        const [from, to] = [Math.max(a, -reach), Math.min(b, reach)], y = (low + high) / 2, colour = light(strength * dim(y), night(y));
        if (front) mesh.box((from + to) / 2, y, side * Z, to - from, high - low, 2 * off, colour, 'emissive');
        else mesh.box(side * X, y, (from + to) / 2, 2 * off, high - low, to - from, colour, 'emissive');
      };
      for (const at of [-reach, ...(front ? xs : zs), reach]) for (const k of [0, 1]) strip(at - half, at + half, foot + (k * (top - foot)) / 2, foot + ((k + 1) * (top - foot)) / 2, part);
      for (const y of [foot, ...ys, top]) strip(-reach, reach, Math.max(foot, y - half), Math.min(top, y + half), part);
    }
  });

  // Its light on the ground, which pales as it goes.
  const RINGS = 8, reach = Math.min(0.6, w / 2 - X, d / 2 - Z) - STEP;
  for (let n = 0; n < RINGS; n++) {
    const [near, far] = [n, n + 1].map((k) => (k / RINGS) * reach), colour = light(0.36 * (1 - (n + 0.5) / RINGS) ** 2.4 + 0.012);
    for (const s of [-1, 1]) {
      mesh.box(0, 1 / 256, s * (Z + (near + far) / 2), 2 * (X + far), 1 / 128, far - near, colour, 'emissive');
      mesh.box(s * (X + (near + far) / 2), 1 / 256, 0, far - near, 1 / 128, 2 * (Z + near), colour, 'emissive');
    }
  }
}

// ---- the inside ----

let room, visitor, placed = false;

// Called once, before the visitor steps in. The program also runs at the block's host, where nothing is
// drawn and `world.isHost` is true. THE OTHER END OF THE BLOCK in the contract (program.d.ts) shows what
// that copy is good for: something the visitors change for each other.
export async function init(block) {
  if (world.isHost) return;
  room = buildRoom(scene, world, { ...measure(block.size), colour: LINE });

  // CHANGE: build here. This room is only where it begins, and may go altogether.
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(1, 0.4, 1), new THREE.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.3 }));
  plinth.position.set(-1.6, 0.2, -1.6);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.25, 32, 16), new THREE.MeshStandardMaterial({ color: 0xe6e1d8, roughness: 0.35 }));
  ball.position.set(1.4, 1.5, 1.4);
  plinth.castShadow = ball.castShadow = true;
  scene.add(plinth, ball);

  // The program's own physics, with the drawn floor and plinth in it: the ball, and the visitor as a capsule.
  await physics.start();
  physics.body('dynamic', { object: ball, mass: 2, angularDamping: 0.3 }).shape({ sphere: 0.25 }, { restitution: 0.6 });
  visitor = physics.body('kinematic');
  visitor.shape({ capsule: [0.3, 0.6] });
}

// Called when the visitor steps in, and leave() when they step out: sound begins and ends there.
export function enter() {
  placed = false;
}

// Called for each picture while the visitor is inside, and 20 times a second while their tab is hidden: what
// moves goes here. `f.time` is in seconds, `f.me` is the visitor and `f.others` is everybody else in the block.
export function frame(f) {
  if (world.isHost) return;
  room.pulse.value = 1 + 0.06 * Math.sin(f.time * 0.9);

  // The capsule goes where the visitor stands, and pushes the ball on its way; the first time it is put there.
  const [x, y, z] = f.me.position;
  if (placed) visitor.moveTo([x, y + 0.9, z]);
  else visitor.teleport([x, y + 0.9, z]);
  placed = true;
  physics.step(f.delta);
}
