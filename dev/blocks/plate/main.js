// The plate: a room with a lamp and a plate in its floor. Whoever steps onto the plate switches the
// lamp, for everybody who is in the room and for whoever comes later. It is the example of a block
// whose program runs at both ends and has them talk: copy from it.
//
// One program runs as several copies. One runs at every visitor and draws the room. One runs at the
// block's host, as the HOST HALF, and draws nothing: it keeps what everybody shares. This file is all
// of them, and `world.isHost` says which one a copy is.
//
//   a visitor's copy   sees its own visitor step onto the plate (`frame`), and tells the host half:
//                      app.send('toggle').
//   the host half      hears it (`app.on('toggle', ...)`), sees for itself that this visitor is at
//                      the plate, and writes the shared state, `app.state`: whether the lamp is
//                      on, how often it was switched, and who did it last.
//   every copy         is sent what changed of the state, hears 'state', and lights the lamp from
//                      it. A visitor who arrives later is welcomed with the whole state.
//
// The state belongs to one run of the host half: when the host reloads the folder, the lamp is off
// again and the count is 0.
//
// The box is 8 x 4 x 8 m (block.json). Lengths are metres, +Y is up, and the origin is the middle of
// the box's floor. The room is open to the front (-z) and has walls on its other three sides.
import * as THREE from 'three';
import { color, uniform } from 'three/tsl';
import { scene, world, app } from 'mv';

// The measures of the room, which the outside and the inside both draw from.
const FLOOR = 0.1; // how thick the floor is
const WALL = 3; // how high the walls are
const PLATE = { x: 0, z: -1, radius: 0.7 }; // the plate, towards the front
const LAMP = { x: 0, z: 2, post: 2.4, globe: 0.3 }; // the lamp, behind it
const AMBER = 0xffbf33;
const TEAL = 0x2ec4b6;
/** How many of the other people in the room are shown, each as a small light above their head. */
const PEOPLE_SHOWN = 8;

// ---- the outside: what everybody sees from the street ----
//
// It is drawn once and may depend on nothing but the program's files and the box, so it cannot show
// whether the lamp is on: the globe is drawn pale and unlit.
export function outside(mesh, block) {
  const [w, , d] = block.size;
  const edge = 0.01; // everything stays a centimetre inside the box
  const stone = 0x39424e;
  mesh.box(0, FLOOR / 2, 0, w - 2 * edge, FLOOR, d - 2 * edge, 0x1c2733);
  mesh.box(0, WALL / 2, d / 2 - 0.1, w - 2 * edge, WALL, 0.2 - 2 * edge, stone); // the back wall
  for (const side of [-1, 1]) mesh.box(side * (w / 2 - 0.1), WALL / 2, 0, 0.2 - 2 * edge, WALL, d - 2 * edge, stone);
  mesh.rod([PLATE.x, FLOOR, PLATE.z], [PLATE.x, FLOOR + 0.04, PLATE.z], PLATE.radius, { colour: TEAL, kind: 'glow' }, { sides: 24 });
  mesh.rod([LAMP.x, FLOOR, LAMP.z], [LAMP.x, FLOOR + LAMP.post, LAMP.z], 0.04, 0x2a2d34);
  mesh.sphere(LAMP.x, FLOOR + LAMP.post + LAMP.globe, LAMP.z, LAMP.globe, LAMP.globe, LAMP.globe, 0xb8b2a0, 16, 10);
}

// ---- the host half: what everybody shares ----
//
// It runs at the block's host, in a process of its own without a canvas, so it makes nothing to
// draw. `app.state` is plain data that the host half alone writes; what changed of it is sent to
// every visitor's copy by itself.
//
// A visitor can change the copy that runs on their machine, so an event is a claim and no more. One
// thing about it is true whatever the sender wrote: `from`, the number they go by in this block. The
// rest the host half checks against what it knows itself, which here is where everybody stands.
const REACH = PLATE.radius + 1; // how near the plate's middle counts: the place it has of a visitor is a moment old
const PATIENCE = 0.5; // for how many seconds an event waits for a place that bears it out

/** The steps that were told and not seen yet: who, and how long each still waits. */
let steps = [];

function hostHalf() {
  app.state = { on: false, toggles: 0, by: 0 };
  app.on('toggle', (_data, from) => steps.push({ from, left: PATIENCE }));
  console.log('the plate is ready');
}

/** Twenty times a second: whoever told of a step and is seen at the plate has switched the lamp. */
function hostFrame(f) {
  steps = steps.filter((step) => {
    const who = f.others.find((other) => other.id === step.from);
    if (who && Math.hypot(who.position[0] - PLATE.x, who.position[2] - PLATE.z) < REACH) {
      app.state.on = !app.state.on;
      app.state.toggles += 1;
      app.state.by = step.from;
      return false;
    }
    step.left -= f.delta;
    return step.left > 0; // an event that nothing bears out is let go
  });
}

// ---- a visitor's copy: the room ----

/** How bright the lamp's globe glows. A uniform is how a surface changes without its material being made anew. */
const glow = uniform(0);
let light, ring, sign, pen;
const people = [];
/** How lit the lamp is to be (0 or 1), and how lit it is now, on its way there. */
let wanted = 0;
let lit = 0;
/** Whether the visitor stood on the plate at the frame before. */
let standing = false;

export function init(block) {
  if (world.isHost) return hostHalf();
  const [w, , d] = block.size;
  const standard = (colour, more) => new THREE.MeshStandardMaterial({ color: colour, roughness: 0.9, ...more });
  const add = (geometry, material, x, y, z, name = '') => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.name = name;
    scene.add(mesh);
    return mesh;
  };
  scene.background = new THREE.Color(0x0b1018);
  scene.add(new THREE.HemisphereLight(0x9fb0d0, 0x2a2f3a, 2));

  const stone = standard(0x39424e);
  add(new THREE.BoxGeometry(w, FLOOR, d), standard(0x1c2733), 0, FLOOR / 2, 0);
  add(new THREE.BoxGeometry(w, WALL, 0.2), stone, 0, WALL / 2, d / 2 - 0.1);
  for (const side of [-1, 1]) add(new THREE.BoxGeometry(0.2, WALL, d), stone, side * (w / 2 - 0.1), WALL / 2, 0);

  // The plate, and on it a ring that is lit while the host half answers this copy.
  add(new THREE.CylinderGeometry(PLATE.radius, PLATE.radius, 0.04, 32), standard(0x4a5766), PLATE.x, FLOOR + 0.02, PLATE.z, 'plate');
  ring = add(new THREE.TorusGeometry(PLATE.radius - 0.06, 0.03, 8, 48), new THREE.MeshBasicMaterial({ color: TEAL }), PLATE.x, FLOOR + 0.05, PLATE.z, 'plate ring');
  ring.rotation.x = Math.PI / 2;
  ring.visible = false;

  // The lamp: a post, a globe that glows as much as `glow` says, and the light it gives.
  add(new THREE.CylinderGeometry(0.04, 0.04, LAMP.post), standard(0x2a2d34), LAMP.x, FLOOR + LAMP.post / 2, LAMP.z);
  const globe = standard(0xb8b2a0);
  globe.emissiveNode = color(AMBER).mul(glow);
  add(new THREE.SphereGeometry(LAMP.globe, 24, 16), globe, LAMP.x, FLOOR + LAMP.post + LAMP.globe, LAMP.z, 'lamp globe');
  light = new THREE.PointLight(AMBER, 0);
  light.position.set(LAMP.x, FLOOR + LAMP.post + LAMP.globe, LAMP.z);
  light.name = 'lamp light';
  scene.add(light);

  // A sign on the lamp's post says what the state holds. Its text is painted on a canvas. It has two
  // faces with the post between them, so the post stands in front of neither, wherever one looks from.
  const canvas = new OffscreenCanvas(512, 128);
  pen = canvas.getContext('2d');
  sign = new THREE.CanvasTexture(canvas);
  sign.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.PlaneGeometry(2.8, 0.7);
  const text = new THREE.MeshBasicMaterial({ map: sign });
  add(face, text, LAMP.x, 1.9, LAMP.z - 0.05, 'sign').rotation.y = Math.PI;
  add(face, text, LAMP.x, 1.9, LAMP.z + 0.05, 'sign, from behind');
  write('no word from the host yet', '');

  // The other people in the room, each a small light above their head, hidden until somebody is there.
  for (let n = 0; n < PEOPLE_SHOWN; n++) {
    const person = add(new THREE.SphereGeometry(0.08, 12, 8), new THREE.MeshBasicMaterial({ color: TEAL }), 0, 0, 0, 'person');
    person.visible = false;
    people.push(person);
  }

  world.set({ toneMapping: 'aces', post: { bloom: { strength: 0.4, radius: 0.5, threshold: 1 } } });

  // The state only ever arrives this way: with the host's welcome, and then whenever it changes.
  // `init` never waits for it. Every change gives `app.state` a new object, so it is read again.
  app.on('state', () => {
    const { on = false, toggles = 0, by = 0 } = app.state;
    wanted = on ? 1 : 0;
    const who = by === world.me ? 'you' : `visitor ${by}`;
    write(`the lamp is ${on ? 'on' : 'off'}`, toggles === 0 ? 'nobody has switched it yet' : `switches: ${toggles}, the last by ${who}`);
  });
}

/** Paints the sign's two lines, each made narrower if it is too long for the sign. */
function write(first, second) {
  pen.fillStyle = '#0d1218';
  pen.fillRect(0, 0, 512, 128);
  pen.fillStyle = '#ffd98a';
  pen.font = '36px sans-serif';
  pen.textAlign = 'center';
  pen.textBaseline = 'middle';
  pen.fillText(first, 256, 40, 480);
  pen.fillText(second, 256, 90, 480);
  sign.needsUpdate = true;
}

// Once for each picture while the visitor is inside, in a visitor's copy. The host half is called
// too, twenty times a second, with `f.me` null and everybody inside in `f.others`.
export function frame(f) {
  if (world.isHost) return hostFrame(f);

  // The visitor's own feet, in the block's frame. Stepping onto the plate is told to the host half
  // once, and only while there is one to tell (`world.me` is the number this visitor goes by, and 0
  // while no host half answers). A send before that would be held and go out with the welcome: right
  // for a message that still holds later, wrong for a step somebody took a minute ago.
  const [x, , z] = f.me.position;
  const onPlate = Math.hypot(x - PLATE.x, z - PLATE.z) < PLATE.radius;
  if (onPlate && !standing && world.me !== 0) app.send('toggle');
  standing = onPlate;

  ring.visible = world.me !== 0;

  // The lamp goes towards what the state says, over a moment.
  lit += (wanted - lit) * Math.min(1, f.delta * 6);
  glow.value = 3 * lit;
  light.intensity = 30 * lit;

  // The others inside the box, by the pose the page has of each. The objects are used again at
  // the next frame, so what is kept of them is copied: here into the place of a small light.
  for (const [n, person] of people.entries()) {
    const other = f.others[n];
    person.visible = other !== undefined;
    if (other) person.position.set(other.head.position[0], other.head.position[1] + 0.35, other.head.position[2]);
  }
}

export function leave() {
  standing = false;
}
