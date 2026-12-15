// The starter: a walled garden with a gate, a tree and some lamps. Copy this folder to blocks/<name>,
// set `size` in block.json, serve it, and then change it while it is served. It fits itself to any size
// from 6 x 4 x 6 m to 60 x 20 x 60 m. CHANGE marks each place an author will want to change first.
//
// A block is seen twice. `outside` draws what people see from the street: one mesh, drawn once. `init`
// and `frame` are the inside, a three.js scene of its own, which a visitor is in once they have stepped
// through the wall of the box. Both should show the same place, so what they share is drawn by the same
// functions here, with a pen: the street's pen is the mesh writer that `outside` is handed, and the
// inside's is `roomPen` below, which has the writer's calls box(), rod() and sphere().
//
// Lengths are metres and +Y is up. The origin is the middle of the floor of the block's box, and what
// `outside` draws has to stay in the box. `mv-host --api` prints everything a program may do.
import * as THREE from 'three';
import { scene, world } from 'mv';

// CHANGE which side the gate is in: '+z', '-z', '+x' or '-x'. A block is never turned, so this is the
// side that faces the start of the world where the block stands, which its host says (`faces`).
const FRONT = '+z';

// CHANGE the colours. A colour alone is lit by the lamps and the sky; one with `kind: 'glow'` is bright by itself.
const GRASS = 0x4f7a4a;
const PAVING = 0xa79f92;
const WALL = 0xb9a58c;
const COPING = 0x7d6c5c;
const WOOD = 0x8a6244;
const LEAVES = 0x5f9e5a;
const LAMP = { colour: 0xffc46b, kind: 'glow' };
const SKY = 0x2a3a66; // of the inside alone: from the street the world's own sky is seen

// The garden is drawn as if its gate were in the +z side, with x running to the right of whoever stands
// before it, and then turned as a whole. This is by how much, in radians to the left seen from above.
const TURN = { '+z': 0, '+x': Math.PI / 2, '-z': Math.PI, '-x': -Math.PI / 2 }[FRONT];

/** The garden's measures, worked out from the box: nothing below is as large as it is by itself. */
function measure([x, height, z]) {
  const turned = FRONT.endsWith('x');
  // A centimetre is left to every wall of the box.
  const width = (turned ? z : x) - 0.02;
  const depth = (turned ? x : z) - 0.02;
  const wall = Math.min(2.2, height * 0.45);
  const gate = Math.min(5, width * 0.4);
  const tree = Math.min(height - 0.2, 2.6 + 0.2 * Math.min(width, depth));
  return { width, depth, wall, gate, tree, crown: tree * 0.32 };
}

// ---- what both halves show ----

/** CHANGE the garden: everything that stands still. */
function garden(pen, { width, depth, wall, gate, tree, crown }) {
  // People walk with their feet at y = 0, so the ground is thin.
  pen.box(0, 0.02, 0, width, 0.04, depth, GRASS);
  pen.box(0, 0.03, depth / 4, gate * 0.6, 0.06, depth / 2, PAVING); // the path, from the gate to the tree
  pen.rod([0, 0, 0], [0, 0.08, 0], crown, PAVING, { sides: 32 });

  // The walls, each with a coping: one at the back, one at either side, and two in front with the gate between them.
  const [edgeX, edgeZ] = [width / 2 - 0.2, depth / 2 - 0.2];
  const side = (width - gate) / 2;
  const walls = [[0, -edgeZ, width, 0.4], [-edgeX, 0, 0.4, depth - 0.8], [edgeX, 0, 0.4, depth - 0.8]];
  for (const way of [-1, 1]) walls.push([way * (gate + side) / 2, edgeZ, side, 0.4]);
  for (const [x, z, w, d] of walls) {
    pen.box(x, wall / 2, z, w - 0.1, wall, d - 0.1, WALL);
    pen.box(x, wall + 0.06, z, w, 0.12, d, COPING);
  }
  // A lamp on the walls every four metres or so.
  for (const [x, z, w, d] of walls) {
    const lamps = Math.max(1, Math.round(Math.max(w, d) / 4));
    for (let n = 0; n < lamps; n++) {
      const along = (n + 0.5) / lamps - 0.5;
      pen.sphere(w > d ? x + along * w : x, wall + 0.24, d > w ? z + along * d : z, 0.12, 0.12, 0.12, LAMP, 10, 6);
    }
  }
  // The gate: two posts and a lit bar over them, which is what is seen of it from far off.
  for (const way of [-1, 1]) pen.box(way * (gate / 2 + 0.2), wall / 2 + 0.25, edgeZ, 0.4, wall + 0.5, 0.4, COPING);
  pen.box(0, wall + 0.56, edgeZ, gate + 0.8, 0.12, 0.2, LAMP);

  // The tree: a trunk, and a crown of balls. Each is x, y, z and a radius, for a crown one metre in radius.
  pen.rod([0, 0, 0], [0, tree - crown, 0], tree * 0.045, WOOD, { sides: 10, top: tree * 0.025 });
  for (const [x, y, z, radius] of [[0, 0.3, 0, 0.7], [0.45, -0.1, 0.2, 0.5], [-0.4, 0, 0.3, 0.5], [0.1, -0.15, -0.45, 0.5], [-0.45, -0.2, -0.2, 0.42]]) {
    const r = radius * crown;
    pen.sphere(x * crown, tree - crown + y * crown, z * crown, r, r, r, LEAVES, 14, 9);
  }

  // A bench on either side of the tree.
  for (const way of [-1, 1]) {
    const x = way * (crown + (edgeX - crown) / 2);
    pen.box(x, 0.5, 0, 0.45, 0.08, 1.6, WOOD);
    for (const z of [-0.6, 0.6]) pen.box(x, 0.23, z, 0.4, 0.46, 0.1, WOOD);
  }
}

/** A lantern on its string, drawn around an origin of its own: the point it hangs from. */
function lantern(pen) {
  pen.rod([0, 0, 0], [0, -0.5, 0], 0.01, WOOD, { sides: 4 });
  pen.sphere(0, -0.6, 0, 0.13, 0.15, 0.13, LAMP, 12, 8);
}

/** Where the lanterns hang from: a ring under the crown. */
function lanternPlaces({ tree, crown }) {
  const count = 4 + Math.round(crown);
  return Array.from({ length: count }, (_, n) => {
    const angle = ((n + 0.5) / count) * 2 * Math.PI;
    return [Math.sin(angle) * crown * 0.7, tree - crown * 1.3, Math.cos(angle) * crown * 0.7];
  });
}

// ---- the outside ----

// What everybody sees from the street. It has to come out the same on every machine: no Math.random(),
// no clock, and nothing of `three` or `mv` in here.
export function outside(mesh, block) {
  const measures = measure(block.size);
  mesh.push(0, 0, 0, TURN);
  garden(mesh, measures);
  for (const [x, y, z] of lanternPlaces(measures)) {
    mesh.push(x, y, z);
    lantern(mesh);
    mesh.pop();
  }
  // CHANGE what is seen from the street alone: draw it here, with any call of the mesh writer.
  mesh.pop();
}

// ---- the inside ----

/** A pen for the inside: the mesh writer's calls box(), rod() and sphere(), each of which adds a three.js mesh to `group`. */
function roomPen(group) {
  const add = (geometry, style, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material(style));
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = style !== LAMP;
    group.add(mesh);
    return mesh;
  };
  return {
    box: (x, y, z, w, h, d, style) => add(new THREE.BoxGeometry(w, h, d), style, x, y, z),
    sphere: (x, y, z, rx, ry, rz, style, sides, rings) => add(new THREE.SphereGeometry(1, sides, rings), style, x, y, z).scale.set(rx, ry, rz),
    rod(a, b, radius, style, { sides = 8, top = radius } = {}) {
      const [from, to] = [new THREE.Vector3(...a), new THREE.Vector3(...b)];
      const middle = from.clone().lerp(to, 0.5);
      const mesh = add(new THREE.CylinderGeometry(top, radius, from.distanceTo(to), sides), style, ...middle);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.sub(from).normalize());
    },
  };
}

/** One material for each colour above, made when it is first asked for. */
const materials = new Map();
function material(style) {
  if (!materials.has(style)) {
    const { colour, kind } = typeof style === 'object' ? style : { colour: style };
    materials.set(style, new THREE.MeshStandardMaterial(kind === 'glow' ? { color: 0x000000, emissive: colour, emissiveIntensity: 2 } : { color: colour, roughness: 0.9 }));
  }
  return materials.get(style);
}

/** The lanterns, which `frame` swings. */
const lanterns = [];

// Called once, before the visitor steps in. The program also runs at the block's host, where nothing is
// drawn and `world.isHost` is true. dev/blocks/plate shows what that copy is good for: something the
// visitors change for each other.
export function init(block) {
  if (world.isHost) return;
  const measures = measure(block.size);
  const all = new THREE.Group();
  all.rotation.y = TURN;
  scene.add(all);

  garden(roomPen(all), measures);
  for (const [x, y, z] of lanternPlaces(measures)) {
    const hanging = new THREE.Group();
    hanging.position.set(x, y, z);
    all.add(hanging);
    lantern(roomPen(hanging));
    lanterns.push(hanging);
  }

  // CHANGE the sky and the light. The world outside is not drawn while a visitor is in here, so beyond
  // the walls there is what this draws: a meadow that fades into the sky.
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, 30, 160);
  const meadow = new THREE.Mesh(new THREE.CircleGeometry(200, 48), material(GRASS));
  meadow.rotation.x = -Math.PI / 2;
  scene.add(meadow);

  const { width, depth, tree, crown } = measures;
  scene.add(new THREE.HemisphereLight(0xa9bdf0, 0x4a5a48, 2));
  const moon = new THREE.DirectionalLight(0xcfdcff, 1.5);
  const reach = Math.hypot(width, depth) / 2 + 1;
  moon.position.set(reach * 0.6, reach + tree, reach * 0.4);
  moon.castShadow = true;
  Object.assign(moon.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: 4 * reach + tree });
  moon.shadow.mapSize.set(2048, 2048);
  moon.shadow.normalBias = 0.05;
  scene.add(moon);
  const glow = new THREE.PointLight(LAMP.colour, 4 * crown * crown);
  glow.position.y = (tree - crown) / 2;
  scene.add(glow);
  world.set({ toneMapping: 'aces', post: { bloom: { strength: 0.4, radius: 0.5, threshold: 1 } } });
}

// Called for each picture while the visitor is inside: CHANGE what moves here. `f.time` is in seconds,
// `f.me` is the visitor and `f.others` is everybody else in the block.
export function frame(f) {
  if (world.isHost) return;
  for (const [n, hanging] of lanterns.entries()) {
    hanging.rotation.x = 0.12 * Math.sin(f.time * 1.1 + n);
    hanging.rotation.z = 0.12 * Math.sin(f.time * 0.9 + 2 * n);
  }
}

// A program may also export enter() and leave(), called when the visitor steps in and out: sound begins and ends there.
