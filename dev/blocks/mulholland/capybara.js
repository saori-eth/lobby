// Whoever steps into the turnout is a capybara on everybody's screen, their own with a camera that follows.
//
// capybara() gives init, enter, frame and leave of its own, which main.js calls after the scene's. While
// the program holds its visitor (HOLDING THE VISITOR in engine/program.d.ts) the visitor walks their
// capybara. Once they have taken themselves back it lives on by itself, on their own screen alone: to the
// others they are still the capybara that stands where they do.
//
// The others: where somebody stands and looks comes to every copy without a word of this program's. Whether
// their animal sits or lies goes through the host half, which keeps it in `app.state.pose`. The rest, every step
// of it, follows from how they move, by the same code that moves one's own.
//
// The animal stands around an origin between its feet and faces -Z, as everything does. One mesh each:
// the trunk, the head, the eyes, two ears, four legs and four paws, all with one fur but the eyes.
import * as T from 'three';
import { uniform } from 'three/tsl';
import { scene, world, audio, control, app } from 'mv';

const { clamp, lerp, damp, smoothstep } = T.MathUtils;
const tau = Math.PI * 2;
/** The turn from one angle to another, the short way round. */
const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const part = (x) => x - Math.floor(x);
const range = (a, b) => a + (b - a) * Math.random();

/** Whether somebody's animal is up (0), sits (1) or lies (2), as the host half has it. */
const poseOf = (id) => app.state.pose?.[id] ?? 0;
let said = 0, sayAgain = 0;
/** Tells the host half what mine does now, and again for as long as it has it otherwise: it may have been started anew, or not have seen me inside yet. */
function say(pose, time) {
  if (world.me === 0 || (pose === said && (poseOf(world.me) === pose || time < sayAgain))) return;
  app.send('pose', said = pose);
  sayAgain = time + 0.5;
}

/** How long a purr is, in seconds. */
const PURR = 0.75;

/** The host half: it keeps who sits and who lies, and passes a purr on to everybody, whose copy plays it as loud as it is near. */
function hostHalf() {
  const poses = app.state.pose = {};
  const purring = new Set(), inside = (id) => world.players().some((one) => one.id === id);
  app.on('pose', (pose, from) => { if (inside(from) && (pose === 1 || pose === 2)) poses[from] = pose; else delete poses[from]; });
  app.on('leave', (id) => { delete poses[id]; });
  // Nobody purrs again before they have done: a changed copy that asks without end is heard once at a time.
  app.on('purr', (_, from) => {
    if (!inside(from) || purring.has(from)) return;
    purring.add(from);
    setTimeout(() => purring.delete(from), PURR * 1000);
    app.send('purr', from);
  });
}

// ---- what stops it ----

const HALF = [12, 8];
// These are the numbers of scene.js: dev/blocks/tests/mulholland.test.mjs holds them to what it draws.
/** The parked car: its middle, its turn, and half its width with the hubs and half its length with the bumpers. */
const CAR = { x: -4.45, z: -2.36, cos: Math.cos(0.88), sin: Math.sin(0.88), w: 1.07, l: 2.28 };
/** The palms' trunks: the foot, the height, the lean and the radius at the foot. The pole of the sign is one that does not lean, with the foot it stands in. */
const TRUNKS = [[-9.1, -5.7, 8.1, 0.96, 0.28], [8.05, -6, 9.7, -1.28, 0.28], [10.21, -4, 6.7, -1.3, 0.28], [5.65, -4.67, 4.7, 0, 0.15]];
/** The guardrail, from its back to the front of its amber markers. It runs on past both walls, and behind it the hill falls away. */
const RAIL = { back: -6.66, front: -6.345, top: 0.84 };
/** The animal as circles along its back: how far behind its middle, and the radius. They lie close enough that no pole comes between two. */
const BODY = [[0.28, 0.26], [0.1, 0.27], [-0.1, 0.27], [-0.3, 0.25], [-0.46, 0.23], [-0.62, 0.21], [-0.78, 0.2]];

/** Moves `at` out of everything solid, and says whether it is free. `side` is where it is: 1 before the rail, -1 behind it, 0 over it. */
function pushOut(at, yaw, side) {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  let worst = 0;
  for (let round = 0; round < 8; round++) {
    worst = 0;
    for (const [back, r] of BODY) {
      let x = at.x + sin * back, z = at.z + cos * back, dx = 0, dz = 0;
      if (side > 0) dz = Math.max(0, RAIL.front + r - z); else if (side < 0) dz = Math.min(0, RAIL.back - r - z);
      for (const [px, pz, , lean, pr] of TRUNKS) {
        // A palm leans over whoever stands at its foot, and the camera needs room over the animal's back.
        const ox = x + dx - px, oz = z + dz - pz, gap = Math.hypot(ox, oz) || 1e-6, deep = pr + (lean ? 0.1 : 0) + r - gap;
        if (deep > 0) { dx += ox / gap * deep; dz += oz / gap * deep; }
      }
      // The car, in its own frame.
      x += dx - CAR.x; z += dz - CAR.z;
      const u = x * CAR.cos - z * CAR.sin, v = x * CAR.sin + z * CAR.cos;
      const cu = clamp(u, -CAR.w, CAR.w), cv = clamp(v, -CAR.l, CAR.l);
      let du = u - cu, dv = v - cv;
      const gap = Math.hypot(du, dv);
      if (gap < r) {
        if (gap > 1e-6) { du *= r / gap - 1; dv *= r / gap - 1; }
        else if (CAR.w - Math.abs(u) < CAR.l - Math.abs(v)) { du = Math.sign(u || 1) * (CAR.w + r) - u; dv = 0; }
        else { du = 0; dv = Math.sign(v || 1) * (CAR.l + r) - v; }
        dx += du * CAR.cos + dv * CAR.sin;
        dz += dv * CAR.cos - du * CAR.sin;
      }
      at.x += dx; at.z += dz;
      worst = Math.max(worst, Math.hypot(dx, dz));
    }
    if (worst < 1e-4) return true;
  }
  return worst < 2e-3;
}

/** Whether the camera may not be at a place, with a hand's breadth to spare around everything. */
function shut({ x, y, z }) {
  if (y < 0.24 || y > 4.3 || Math.abs(x) > HALF[0] - 0.12 || z > HALF[1] - 0.12) return true;
  // It may look back over the rail where the scrub behind it is low.
  if (z < (y > RAIL.top + 0.22 ? lerp(-7.7, -6.1, smoothstep(Math.abs(x), 4.2, 6)) : -6.1)) return true;
  for (const [px, pz, h, lean, r] of TRUNKS) {
    const t = y / h;
    if (Math.hypot(x - px - lean * t ** 1.5, z - pz - (lean ? t * 0.4 : 0)) < r + 0.16) return true;
  }
  if (Math.abs(x - 5.65) < 1.5 && y > 2.8 && y < 3.62 && Math.abs(z + 4.59) < 0.24) return true;
  const u = (x - CAR.x) * CAR.cos - (z - CAR.z) * CAR.sin, v = (x - CAR.x) * CAR.sin + (z - CAR.z) * CAR.cos;
  if (Math.abs(u) > CAR.w + 0.16 || Math.abs(v) > CAR.l + 0.16) return false;
  return y < 1.05 || (y < 1.54 && Math.abs(v - 0.19) < 1.7);
}

// For the test alone.
export { BODY, pushOut, shut };

// ---- its shape ----

/** A seamless scrap of fur: short strokes along the body. */
function fur() {
  const side = 256, canvas = new OffscreenCanvas(side, side), g = canvas.getContext('2d');
  g.fillStyle = '#c9c9c9'; g.fillRect(0, 0, side, side);
  for (let i = 0; i < 5200; i++) {
    const x = Math.random() * side, y = Math.random() * side, l = range(9, 30), s = range(-3, 3);
    const light = Math.random() < 0.5;
    g.strokeStyle = light ? `rgba(255,250,240,${range(0.1, 0.5)})` : `rgba(40,28,20,${range(0.08, 0.4)})`;
    g.lineWidth = range(0.6, 1.7);
    for (const [dx, dy] of [[0, 0], [0, -side], [side, 0], [-side, 0]]) {
      g.beginPath(); g.moveTo(x + dx, y + dy); g.lineTo(x + s + dx, y + l + dy); g.stroke();
    }
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

const COAT = new T.Color(0xc9a27c), BACK = new T.Color(0xa87f5c), BELLY = new T.Color(0xe2c49c), SOOT = new T.Color(0x3d2a24), PINK = new T.Color(0x9a6a5c);

/** One mesh that is put together from pieces: shapes of three, skins along a row of rings, and tufts. */
function pieces() {
  const xyz = [], normals = [], colors = [], uv = [], index = [];
  const v = new T.Vector3(), n = new T.Vector3(), c = new T.Color(), flip = new T.Matrix3();
  const write = (p, d, tint, s, t) => {
    xyz.push(p.x, p.y, p.z); normals.push(d.x, d.y, d.z); colors.push(tint.r, tint.g, tint.b); uv.push(s, t);
    return xyz.length / 3 - 1;
  };
  return {
    /** A shape of three's, in one colour or in what `color(c, point, normal)` writes to c. */
    add(geometry, matrix, color) {
      const { position, normal, uv: map } = geometry.attributes, first = xyz.length / 3;
      flip.getNormalMatrix(matrix);
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(matrix);
        n.fromBufferAttribute(normal, i).applyMatrix3(flip).normalize();
        if (typeof color === 'function') color(c, v, n); else c.copy(color);
        write(v, n, c, map ? map.getX(i) : 0, map ? map.getY(i) : 0);
      }
      const order = geometry.index ? geometry.index.array : Array.from({ length: position.count }, (_, i) => i);
      for (const i of order) index.push(first + i);
    },
    /** Short hairs that stand off a skin and lie along `way`, so that its edge is soft: `count` of them, `long` metres, where `where(point)` allows. */
    tufts(skin, count, long, color, where = () => true, way = [0, -0.35, 1], off = 0.3) {
      const a = new T.Vector3(), b = new T.Vector3(), lie = new T.Vector3();
      const { position, normal } = skin.attributes, order = skin.index.array;
      for (let i = 0; i < count; i++) {
        const k = 3 * Math.floor(Math.random() * order.length / 3), [p, q, r] = [order[k], order[k + 1], order[k + 2]];
        const s = Math.random(), t = Math.random() * (1 - s);
        v.set(0, 0, 0); n.set(0, 0, 0);
        for (const [j, w] of [[p, s], [q, t], [r, 1 - s - t]]) {
          v.addScaledVector(a.fromBufferAttribute(position, j), w);
          n.addScaledVector(a.fromBufferAttribute(normal, j), w);
        }
        if (!where(v)) continue;
        n.normalize();
        lie.set(way[0] + range(-0.3, 0.3), way[1], way[2]).addScaledVector(n, -lie.dot(n)).normalize();
        color(c, v, n);
        c.multiplyScalar(range(0.84, 1.14));
        const l = long * range(0.6, 1.3);
        b.crossVectors(n, lie).multiplyScalar(l * 0.07);
        a.copy(v).addScaledVector(lie, l).addScaledVector(n, l * off);
        v.addScaledVector(n, -0.003);
        const one = write(lie.copy(v).sub(b), n, c, 0, 0), two = write(lie.copy(v).add(b), n, c, 0.02, 0);
        index.push(two, one, write(a, n, c, 0.01, 0.15));
      }
    },
    geometry() {
      const g = new T.BufferGeometry();
      for (const [name, data] of Object.entries({ position: xyz, normal: normals, color: colors, uv })) g.setAttribute(name, new T.Float32BufferAttribute(data, name === 'uv' ? 2 : 3));
      return g.setIndex(index);
    },
  };
}

/**
 * A skin over a row of rings [z, middle y, half width, up, down, how square], from the tail to the nose.
 * Gives the geometry, and `at(s, a)`: the point of the skin s of the way along and at the angle a, where 0 is
 * its right side and a quarter turn its top.
 */
function skin(rings, rows, sides, repeat) {
  const last = rings.length - 1, ring = [0, 0, 0, 0, 0, 0];
  const at = (s, a, out = new T.Vector3()) => {
    const u = clamp(s, 0, 1) * last, i = Math.min(last - 1, Math.floor(u)), t = u - i;
    const p = rings[Math.max(0, i - 1)], q = rings[i], r = rings[i + 1], w = rings[Math.min(last, i + 2)];
    for (let k = 0; k < 6; k++) {
      ring[k] = 0.5 * (2 * q[k] + (r[k] - p[k]) * t + (2 * p[k] - 5 * q[k] + 4 * r[k] - w[k]) * t * t + (3 * q[k] - p[k] - 3 * r[k] + w[k]) * t ** 3);
    }
    const [z, y, half, up, down, square] = ring, c = Math.cos(a), d = Math.sin(a), e = 2 / square;
    return out.set(Math.max(0, half) * Math.sign(c) * Math.abs(c) ** e, y + (d > 0 ? up : down) * Math.sign(d) * Math.abs(d) ** e, z);
  };
  const g = new T.BufferGeometry(), p = new T.Vector3(), xyz = [], uv = [], index = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= sides; i++) {
    at(j / rows, i / sides * tau - Math.PI / 2, p);
    xyz.push(p.x, p.y, p.z);
    uv.push(i / sides * repeat[0], -j / rows * repeat[1]);
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < sides; i++) {
    const a = j * (sides + 1) + i, b = a + sides + 1;
    index.push(a, b, a + 1, b, b + 1, a + 1);
  }
  g.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(index).computeVertexNormals();
  // The seam runs along the belly: both its sides are to be lit alike.
  const n = g.attributes.normal, d = new T.Vector3();
  for (let j = 0; j <= rows; j++) {
    const a = j * (sides + 1), b = a + sides;
    d.fromBufferAttribute(n, a).add(p.fromBufferAttribute(n, b)).normalize();
    n.setXYZ(a, d.x, d.y, d.z); n.setXYZ(b, d.x, d.y, d.z);
  }
  return { geometry: g, at };
}

/** The colour of the trunk and the legs: dark along the back, pale below, and nowhere quite even. */
function coat(c, p, n) {
  c.copy(COAT);
  if (n.y > 0) c.lerp(BACK, 0.8 * n.y ** 1.5); else c.lerp(BELLY, 0.7 * -n.y);
  c.multiplyScalar(1 + 0.1 * Math.sin(p.x * 31 + 2 * Math.sin(p.z * 17)) * Math.sin(p.z * 23 + p.y * 19));
}

/** Where the trunk turns and where the head turns on it, as they are drawn, and how high the trunk's middle is over the ground. */
const MIDDLE = 0.42, STANDS = 0.385, NECK = [0, 0.565, -0.47];
const EYE = { s: 0.53, a: 0.83, r: 0.029 };

/** Makes the meshes. Gives the group and the parts that move, and nothing is seen of it yet. */
function build() {
  const map = fur();
  const hair = new T.MeshStandardMaterial({ map, bumpMap: map, bumpScale: 1.2, roughness: 0.86, vertexColors: true });
  const root = new T.Group(), trunk = new T.Group(), head = new T.Group(), one = new T.Matrix4();
  const place = (x, y, z, sx = 1, sy = sx, sz = sx, rx = 0, ry = 0, rz = 0) => one.compose(new T.Vector3(x, y, z), new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz)), new T.Vector3(sx, sy, sz));
  const mesh = (made, parent, material = hair) => {
    const m = new T.Mesh(made.geometry(), material);
    parent.add(m);
    return m;
  };
  const ball = new T.SphereGeometry(1, 18, 12);
  scene.add(root);
  root.add(trunk);
  trunk.add(head);
  head.scale.setScalar(1.1);
  head.position.set(NECK[0], NECK[1] - MIDDLE, NECK[2]);

  // The trunk: a barrel that ends behind in a round rump with no tail, and in front in a thick neck.
  const barrel = skin([
    [0.535, 0.43, 0.004, 0.004, 0.004, 2], [0.522, 0.43, 0.09, 0.09, 0.1, 2], [0.47, 0.43, 0.175, 0.17, 0.18, 2.1], [0.36, 0.425, 0.235, 0.222, 0.222, 2.2],
    [0.2, 0.42, 0.265, 0.25, 0.238, 2.25], [0, 0.415, 0.275, 0.25, 0.242, 2.25], [-0.2, 0.42, 0.262, 0.24, 0.228, 2.2], [-0.36, 0.44, 0.225, 0.228, 0.2, 2.15],
    [-0.47, 0.48, 0.175, 0.198, 0.17, 2.1], [-0.55, 0.525, 0.128, 0.14, 0.12, 2.1], [-0.61, 0.55, 0.08, 0.08, 0.07, 2], [-0.625, 0.55, 0.004, 0.004, 0.004, 2],
  ].map(([z, y, ...more]) => [z, y - MIDDLE, ...more]), 48, 40, [5, 5]);
  const trunkMade = pieces();
  trunkMade.add(barrel.geometry, one.identity(), coat);
  trunkMade.tufts(barrel.geometry, 5200, 0.055, coat, (p) => p.z > -0.5);
  const trunkMesh = mesh(trunkMade, trunk);

  // The head: long and deep, flat on top, and cut off square in front.
  const skull = skin([
    [0.1, -0.02, 0.004, 0.004, 0.004, 2], [0.07, -0.02, 0.09, 0.09, 0.09, 2], [0, -0.005, 0.128, 0.128, 0.14, 2.1], [-0.09, 0, 0.138, 0.146, 0.16, 2.3],
    [-0.18, -0.005, 0.128, 0.152, 0.16, 2.5], [-0.27, -0.015, 0.108, 0.148, 0.148, 2.7], [-0.35, -0.02, 0.107, 0.142, 0.14, 3], [-0.41, -0.022, 0.11, 0.134, 0.134, 3.2],
    [-0.442, -0.024, 0.099, 0.117, 0.114, 3], [-0.456, -0.026, 0.06, 0.07, 0.07, 2.4], [-0.458, -0.026, 0.004, 0.004, 0.004, 2],
  ], 56, 40, [3, 2.5]);
  const face = (c, p, n) => {
    coat(c, p, n);
    c.lerp(BELLY, 0.35 * smoothstep(-p.y, 0.02, 0.12) * smoothstep(p.z, -0.42, -0.2));
    // The muzzle darkens towards the nose, and a little around the eye.
    c.lerp(SOOT, 0.62 * smoothstep(-p.z, 0.34, 0.45) * smoothstep(p.y, -0.12, 0.05));
    c.lerp(SOOT, 0.4 * (1 - smoothstep(Math.hypot(p.z + 0.185, (p.y - 0.1) * 1.3), 0.028, 0.065)));
  };
  const headMade = pieces(), spot = new T.Vector3();
  headMade.add(skull.geometry, one.identity(), face);
  headMade.tufts(skull.geometry, 1100, 0.032, face, (p) => p.z > -0.36 && Math.hypot(p.z + 0.185, p.y - 0.1) > 0.05);
  for (const d of [-1, 1]) {
    const angle = (a) => (d > 0 ? a : Math.PI - a);
    // A lid that hangs a little over the eye, lower towards the ear, gives it its sleepy look.
    skull.at(EYE.s, angle(EYE.a), spot);
    headMade.add(ball, place(spot.x - d * 0.008, spot.y + 0.018, spot.z + 0.013, 0.024, 0.02, 0.032, 0.5, 0, d * -0.5), face);
    headMade.add(ball, place(d * 0.043, 0.05, -0.449, 0.011, 0.021, 0.012, 0, d * 0.3, d * 0.6), SOOT.clone().multiplyScalar(0.25));
    // The mouth: a dark line from under the nose, back along the cheek.
    const line = new T.CatmullRomCurve3([0.955, 0.925, 0.88, 0.82, 0.75, 0.7].map((s, i) => skull.at(s, angle([-1.45, -1.12, -0.8, -0.56, -0.4, -0.25][i])).multiplyScalar(1.003)));
    headMade.add(new T.TubeGeometry(line, 16, 0.0045, 5), one.identity(), SOOT.clone().multiplyScalar(0.5));
  }
  headMade.add(ball, place(0, 0.05, -0.443, 0.062, 0.036, 0.016), SOOT.clone().lerp(COAT, 0.22));
  // The cleft from the nose down to the mouth.
  headMade.add(ball, place(0, -0.025, -0.4545, 0.004, 0.07, 0.006), SOOT.clone().multiplyScalar(0.5));
  mesh(headMade, head);

  // The eyes shut by being pressed flat, so they are a mesh of their own around their height.
  skull.at(EYE.s, EYE.a, spot);
  const eyesMade = pieces(), gleam = new T.Color(0xffd9a0);
  for (const d of [-1, 1]) {
    eyesMade.add(ball, place(d * (spot.x - 0.007), 0, spot.z, EYE.r * 0.8, EYE.r, EYE.r), (c, p, n) => c.setHex(0x1a0d08).lerp(SOOT, 0.5 * Math.max(0, n.y)));
    eyesMade.add(ball, place(d * (spot.x + 0.0115), 0.009, spot.z - 0.007, 0.004, 0.006, 0.006), gleam);
  }
  const eyes = mesh(eyesMade, head, new T.MeshBasicMaterial({ vertexColors: true }));
  eyes.position.y = spot.y;

  // The ears: small round shells, far back on the head.
  const ears = [-1, 1].map((d) => {
    const made = pieces();
    made.add(ball, place(0, 0.03, 0, 0.033, 0.04, 0.013), (c) => c.copy(BACK).lerp(SOOT, 0.35));
    made.add(ball, place(0, 0.031, -0.0065, 0.024, 0.03, 0.01), (c) => c.copy(PINK).lerp(SOOT, 0.35));
    const ear = mesh(made, head);
    ear.position.set(d * 0.092, 0.105, -0.045);
    ear.rotation.order = 'YXZ';
    return ear;
  });

  // The legs are 1 long from the hip down, and are stretched to where the foot is.
  const limb = (rings) => {
    const { geometry } = skin(rings.map(([y, w, l, z]) => [-y, z, w, l, l, 2.1]), 18, 18, [1.5, 1.5]);
    const made = pieces(), tint = (c, p, n) => {
      coat(c, p, n);
      c.lerp(SOOT, 0.5 * smoothstep(-p.y, 0.55, 1)).multiplyScalar(0.8);
    };
    geometry.rotateX(-Math.PI / 2);
    made.add(geometry, one.identity(), tint);
    made.tufts(geometry, 420, 0.12, tint, (p) => p.y < -0.2 && p.y > -0.85, [0, -1, 0.15], 0.05);
    return made;
  };
  const shapes = {
    fore: limb([[-0.34, 0.004, 0.004, 0], [-0.28, 0.035, 0.04, 0], [-0.08, 0.066, 0.085, 0], [0.22, 0.075, 0.09, 0], [0.5, 0.058, 0.066, 0], [0.76, 0.046, 0.05, 0], [1, 0.042, 0.044, 0], [1.1, 0.02, 0.02, 0]]),
    hind: limb([[-0.5, 0.004, 0.004, 0.01], [-0.42, 0.04, 0.06, 0.01], [-0.18, 0.082, 0.13, 0.01], [0.16, 0.1, 0.145, 0], [0.44, 0.082, 0.11, 0], [0.7, 0.054, 0.062, 0], [0.9, 0.044, 0.047, 0], [1.1, 0.02, 0.02, 0]]),
  };
  const paw = (toes, long) => {
    const made = pieces(), sole = SOOT.clone().lerp(BACK, 0.35);
    made.add(ball, place(0, 0.03, -0.012, 0.047, 0.034, 0.058), sole);
    for (let i = 0; i < toes; i++) {
      const t = i / (toes - 1) * 2 - 1;
      made.add(ball, place(t * 0.038, 0.018, -0.052 - long * (1 - t * t * 0.5), 0.0165, 0.018, 0.03, 0, -t * 0.35), sole);
      made.add(ball, place(t * 0.047, 0.012, -0.08 - long * (1 - t * t * 0.5), 0.009, 0.009, 0.014, 0, -t * 0.35), SOOT.clone().multiplyScalar(0.45));
    }
    return made;
  };
  const feet = { fore: paw(4, 0.012), hind: paw(3, 0.022) };
  const geometry = Object.fromEntries(Object.entries(shapes).map(([name, made]) => [name, [made.geometry(), feet[name].geometry()]]));
  // In the order their feet come down in a walk: the hind foot of a side, then the fore foot.
  const legs = [['hind', -1], ['fore', -1], ['hind', 1], ['fore', 1]].map(([name, d]) => {
    const [leg, foot] = geometry[name].map((g) => new T.Mesh(g, hair));
    root.add(leg, foot);
    const fore = name === 'fore';
    return {
      leg, foot, fore, side: d,
      hip: new T.Vector3(d * (fore ? 0.13 : 0.15), (fore ? 0.35 : 0.37) - MIDDLE, fore ? -0.33 : 0.31),
      // Where the foot is in the block, how it got there, and whether it stands.
      x: 0, y: 0, z: 0, fromX: 0, fromZ: 0, fromY: 0, down: true,
    };
  });

  // Nothing in this scene throws a shadow, so it has a dark patch under it, as the car has.
  const dark = new OffscreenCanvas(64, 64), g = dark.getContext('2d'), grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [t, a] of [[0, 0.8], [0.45, 0.62], [0.8, 0.16], [1, 0]]) grad.addColorStop(t, `rgba(0,0,0,${a})`);
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const shadow = new T.Mesh(new T.PlaneGeometry(0.95, 1.85).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ map: new T.CanvasTexture(dark), transparent: true, depthWrite: false, fog: false }));
  shadow.position.set(0, 0.022, -0.1);
  root.add(shadow);
  root.visible = false;
  trunkMesh.name = 'capybara';
  return { root, trunk, trunkMesh, head, eyes, ears, legs, shadow };
}

/** One more animal, of the same shapes and the same fur. */
function twin(first) {
  const root = first.root.clone(), from = [], to = [];
  first.root.traverse((part) => from.push(part));
  root.traverse((part) => to.push(part));
  const its = (part) => to[from.indexOf(part)];
  root.visible = false;
  its(first.trunkMesh).name = 'another capybara';
  scene.add(root);
  return {
    root, trunk: its(first.trunk), trunkMesh: its(first.trunkMesh), head: its(first.head), eyes: its(first.eyes), ears: first.ears.map(its), shadow: its(first.shadow),
    legs: first.legs.map((one) => ({ ...one, leg: its(one.leg), foot: its(one.foot) })),
  };
}

/** The keys, as caps on a dark plate, with how clearly it is seen as `seen`. In two rows, so that it fits a screen held upright. */
function signpost() {
  const canvas = new OffscreenCanvas(664, 224), g = canvas.getContext('2d'), plain = '46px sans-serif', bold = `bold ${plain}`;
  g.fillStyle = 'rgba(18,12,26,0.66)';
  g.beginPath(); g.roundRect(4, 4, 656, 216, 60); g.fill();
  g.textBaseline = 'middle';
  [[['WASD', 'walk'], ['Shift', 'run']], [['Space', 'hop'], ['E', 'sit']]].forEach((row, j) => row.forEach(([key, does], i) => {
    const x = [52, 384][i], y = 66 + 92 * j;
    g.font = bold;
    const cap = Math.max(68, g.measureText(key).width + 36);
    g.fillStyle = '#ffe2b4'; g.beginPath(); g.roundRect(x, y - 34, cap, 68, 14); g.fill();
    g.fillStyle = '#2a1626'; g.fillText(key, x + (cap - g.measureText(key).width) / 2, y + 2);
    g.font = plain; g.fillStyle = '#fff3df'; g.fillText(does, x + cap + 18, y + 1);
  }));
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const seen = uniform(0);
  const material = new T.SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, fog: false });
  material.opacityNode = seen;
  const sprite = new T.Sprite(material);
  sprite.scale.set(0.9, 0.9 * 224 / 664, 1);
  sprite.renderOrder = 50;
  sprite.visible = false;
  scene.add(sprite);
  return { sprite, seen };
}

/** A short sound: `seconds` of what `sample(t, noise)` gives, at 24,000 a second. */
function sound(seconds, sample) {
  const data = new Float32Array(Math.round(24000 * seconds));
  let low = 0;
  for (let i = 0; i < data.length; i++) {
    low += (2 * Math.random() - 1 - low) * 0.16;
    data[i] = sample(i / 24000, low) * Math.min(1, (data.length - i) / 200);
  }
  return audio.buffer([data], 24000);
}

// ---- its life ----

const STEERING = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
/** Whether the visitor, who steers, has no key down: then it is the stick of a touch screen. */
const byStick = (input) => !STEERING.some((key) => input.down(key));

const WALK = 1.6, RUN = 4.5, HOP = 2.6, FALL = 9.5;
/** The fastest fall that its legs and its ears still tell apart, in metres a second. */
const DROP = 1.5 * HOP;
/** Where else the camera feels for room: turns to the side, and up and down. */
const FEELERS = [0.06, 0.12, 0.24, 0.36, 0.48].flatMap((a) => [[a, 0], [-a, 0], ...(a < 0.3 ? [[0, a], [0, -a]] : [])]);
/** Places to amble to when it is by itself: open ground, most of it with a view. */
const HAUNTS = [[0, -5.1], [2.6, -5], [-0.6, -1.4], [3.2, 0.8], [-5.2, 2.6], [7.3, -1.6], [1.2, 4.2], [-7.2, -5.1]];

/** The animals of the others, by their numbers, and bodies that are nobody's now. */
const herd = new Map(), spares = [];

let sounds;
/** What is heard of all the animals now. A few at once are enough, and one that has ended is still held until it is stopped. */
const voices = [];
function play(which, gain, rate) {
  if (gain < 0.01) return;
  if (voices.length > 5) voices.shift().stop();
  voices.push(audio.play(sounds[which], { gain, rate }));
}

/** An animal: the visitor's own, which makes its body in init(), or with a body given that of somebody else, who is followed. */
export function capybara(body) {
  let sign, hold;
  // The animal: where its middle is, which way it faces, how fast it would go and how fast it does, how fast it rises and for how long it has been in the air.
  const at = new T.Vector3(0, 0, 0), was = new T.Vector3();
  let yaw = 0, speed = 0, pace = 0, rise = 0, air = false, aloft = 0, ready = 0, side = 1, leap = 0;
  let spring = 0, springing = 0, phase = 0, gallop = 0, sit = 0, lie = 0, rest = 0, pose = 0, still = 0, twist = 0;
  // The head and the small things of life, each with the time it next happens.
  let headYaw = 0, headPitch = 0, glance = 0, glanceUntil = 0, nextGlance = 4, nextBlink = 2, blink = 1, nextFlick = 3, flicker = 0, flickSide = 0;
  // The camera: the soft place it looks over, and how far behind that it is.
  const over = new T.Vector3();
  let boom = 0, shown = 0, since = 0;
  // By itself: where it goes, until when, and what it does there.
  const goal = new T.Vector3();
  let alone = false, going = false, until = 0;
  const wish = new T.Vector3(), down = new T.Vector3(0, -1, 0), leg = new T.Vector3(), hip = new T.Vector3();

  /** Puts it somewhere at once, standing on all its feet. */
  function stand(x, z, facing) {
    at.set(x, 0, z); yaw = facing;
    side = z < (RAIL.back + RAIL.front) / 2 ? -1 : 1;
    pushOut(at, yaw, side);
    body.root.visible = true;
    speed = pace = rise = aloft = leap = spring = springing = gallop = sit = lie = rest = pose = still = ready = twist = 0;
    air = false;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    for (const one of body.legs) {
      const hx = one.hip.x, hz = one.hip.z;
      one.x = one.fromX = at.x + hx * cos + hz * sin; one.z = one.fromZ = at.z - hx * sin + hz * cos; one.y = 0; one.down = true;
    }
  }

  /** How loud this one is: somebody else's as loud as it is near. */
  let loud = 1;
  const pat = (gain, rate) => play('pat', gain * loud, rate);
  const purr = () => play('purr', 0.16 * loud, range(0.9, 1.1));

  /** One step of its life: it wants to go towards `wish` (as long as how eagerly, up to 1), fast or not. */
  function live(dt, time, fast, hop) {
    const eager = Math.min(1, wish.length());
    if (eager > 0.02 || hop) { pose = 0; still = 0; } else still += dt;
    // Left standing long enough it sits down by itself, and then lies down.
    if (still > 24 && pose === 0) pose = 1;
    if (pose > 0) rest += dt; else rest = 0;
    if (pose === 1 && rest > 22) pose = 2;
    fold(dt);
    const up = 1 - clamp((sit + lie - 0.12) * 1.6, 0, 1);

    // It turns towards where it goes, and gets up its speed as it comes round.
    let top = 0;
    const before = yaw;
    if (eager > 0.02 && leap === 0) {
      const off = turn(yaw, Math.atan2(-wish.x, -wish.z));
      const rate = lerp(4.6, 3.4, gallop) * up;
      twist = damp(twist, clamp(off * 9, -rate, rate), 14, dt);
      yaw = turn(0, yaw + (Math.abs(twist * dt) > Math.abs(off) ? off : twist * dt));
      top = (fast ? RUN : WALK) * eager * clamp(0.15 + 0.85 * Math.cos(off), 0.06, 1) * up;
    } else twist = damp(twist, 0, 14, dt);
    const push = (top > speed ? (fast ? 7 : 4.5) : 8) * (air ? 0.4 : 1);
    speed += clamp(top - speed, -push * dt, push * dt);

    was.copy(at);
    if (leap > 0) {
      // Over the rail from behind, in one go: the only way through it.
      leap = Math.max(0, leap - dt / 0.8);
      at.z += dt / 0.8 * 2.1;
      pushOut(at, yaw, 0);
      if (leap === 0) side = 1;
    } else {
      at.x -= Math.sin(yaw) * speed * dt; at.z -= Math.cos(yaw) * speed * dt;
      const x = at.x, z = at.z;
      const free = pushOut(at, yaw, side);
      if (side < 0 && eager > 0.02 && wish.z > 0.3 * eager && at.z < z - 1e-4 && !air) {
        // It stands behind the rail and presses against it.
        leap = 1; side = 0; air = true; rise = FALL * 0.4;
        speed = 0;
      }
      if (!free) { at.x = was.x; at.z = was.z; yaw = before; speed = 0; }
      else {
        // What it runs into takes the run out of it, and it slides along at a walk.
        if (Math.hypot(at.x - x, at.z - z) > 1e-4) speed = Math.min(speed, Math.max(Math.hypot(at.x - was.x, at.z - was.z) / Math.max(dt, 1e-3), WALK));
      }
    }

    // The hop: it gathers itself for a moment, goes up, and gives way when it lands.
    if (hop && !air && ready === 0 && up > 0.5) ready = 0.11;
    if (ready > 0) {
      ready = Math.max(0, ready - dt);
      springing -= 9 * dt;
      if (ready === 0) { air = true; rise = HOP; springing = 0.5; pat(0.2, 1.3); }
    }
    if (air) {
      rise -= FALL * dt;
      at.y += rise * dt;
      if (at.y <= 0 && rise < 0 && leap === 0) {
        at.y = 0; air = false; springing = Math.max(rise, -DROP) * 0.42; rise = 0;
        pat(0.42, 0.7);
      }
      at.y = Math.max(0, at.y);
    }
    settle(dt, time, before);
  }

  /** It goes down and gets up, as `pose` says. */
  function fold(dt) {
    sit = damp(sit, pose === 1 ? 1 : 0, pose === 1 ? 4.5 : 8, dt);
    lie = damp(lie, pose === 2 ? 1 : 0, pose === 2 ? 3 : 8, dt);
  }

  /** What follows from how it has just moved, in `took` seconds: the give of its legs, its gait, its feet and the small things. */
  function settle(dt, time, before, took = dt) {
    // In steps of its own: the spring is stiff and a frame may be long.
    for (let n = Math.ceil(dt / 0.012), h = dt / n; n > 0; n--) { springing += (-230 * spring - 21 * springing) * h; spring += springing * h; }
    pace = damp(pace, Math.hypot(at.x - was.x, at.z - was.z) / Math.max(took, 1e-3), 18, dt);
    gallop = damp(gallop, smoothstep(pace, 2, 3.6), 6, dt);
    walk(dt, before);
    looks(dt, time);
  }

  /** One step of somebody else's: it is where they are, and is heard from `ear`. */
  const head = new T.Quaternion(), looking = new T.Euler();
  let last = 0;
  function follow({ id, position: [x, y, z], head: { rotation } }, dt, time, ear) {
    const { x: up, y: facing } = looking.setFromQuaternion(head.fromArray(rotation), 'YXZ');
    const high = y > 0.02;
    if (!body.root.visible || Math.hypot(x - at.x, z - at.z) > 3) {
      // It has just come, as whatever it is by now.
      stand(x, z, facing);
      at.set(x, y, z); air = high; last = time - dt;
      sit = poseOf(id) === 1 ? 1 : 0; lie = poseOf(id) === 2 ? 1 : 0;
    }
    // When a picture comes late they have gone on all the while, and `dt` is never more than a tenth of a second.
    const before = yaw, took = Math.max(dt, time - last, 1e-3);
    last = time;
    was.copy(at);
    at.set(x, y, z);
    // Whoever took themselves back turns as fast as a mouse does, and no animal can.
    yaw = turn(0, yaw + clamp(turn(yaw, facing), -6 * took, 6 * took));
    twist = damp(twist, turn(before, yaw) / took, 14, dt);
    loud = 1 - smoothstep(Math.hypot(x - ear[0], z - ear[2]), 1, 9);
    if (high) rise = damp(rise, clamp((y - was.y) / took, -DROP, DROP), 20, dt);
    if (high && !air) { springing = 0.5; pat(0.2, 1.3); }
    if (!high && air) { springing = Math.min(0, rise) * 0.42; rise = 0; pat(0.42, 0.7); }
    air = high;
    // A hop is over in half a second and a jump in less than one. Whoever is up for longer flies, and paddles.
    aloft = high ? aloft + took : 0;
    // Where they are comes straight from them and this by way of the host: whoever walks is up already.
    pose = pace > 0.3 ? 0 : poseOf(id);
    still = pace > 0.1 ? 0 : still + dt;
    fold(dt);
    settle(dt, time, before, took);
    draw(dt, time, 0, up * 0.5);
  }

  /** The feet: each stands where it came down until its turn comes, so none slides. */
  function walk(dt, before) {
    const gone = Math.hypot(at.x - was.x, at.z - was.z), spun = Math.abs(turn(before, yaw));
    const stride = lerp(0.44 + 0.22 * pace, 0.5 + 0.32 * pace, gallop), duty = lerp(0.62, 0.36, gallop);
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    let astray = 0;
    for (const one of body.legs) {
      const [hx, hz] = place(one);
      astray = Math.max(astray, one.down ? Math.hypot(at.x + hx * cos + hz * sin - one.x, at.z - hx * sin + hz * cos - one.z) : 0.1);
    }
    // Standing, it still brings under itself what was left behind.
    const idle = pace < 0.12 && astray > 0.035 ? dt * 1.7 : 0;
    const paddle = smoothstep(aloft, 0.8, 1.6);
    phase += air ? paddle * (0.8 + 0.15 * pace) * dt : Math.max(gone / stride + spun * 0.34, idle);
    const reach = pace > 0.05 ? duty * stride / 2 * Math.min(1, gone / Math.max(pace * dt, 1e-5)) : 0;
    const turns = [0, lerp(-0.25, -0.5, gallop), lerp(-0.5, -0.12, gallop), lerp(-0.75, -0.62, gallop)];
    for (let i = 0; i < 4; i++) {
      const one = body.legs[i], [hx, hz] = place(one);
      const x = at.x + hx * cos + hz * sin, z = at.z - hx * sin + hz * cos;
      if (air) {
        // In the air the legs trail, and reach for the ground when it comes near. Paddling, they go round as in water.
        const round = (phase + turns[i]) * tau;
        const tuck = clamp(rise / HOP, -1, 1), swing = (one.fore ? -0.1 : 0.15) * (one.fore ? 1 : tuck) + 0.04 + paddle * 0.13 * Math.cos(round);
        one.x = damp(one.x, x + sin * swing, 26, dt) + at.x - was.x; one.z = damp(one.z, z + cos * swing, 26, dt) + at.z - was.z;
        one.y = Math.max(0, at.y + (leap > 0 ? 0.16 : 0.07) * smoothstep(at.y, 0.02, 0.2) + paddle * 0.06 * Math.sin(round));
        one.down = false; one.fromX = one.x; one.fromZ = one.z; one.fromY = one.y;
        continue;
      }
      const t = part(phase + turns[i]);
      if (t < duty || (one.down && idle === 0 && gone === 0 && spun === 0)) {
        if (!one.down) { one.down = true; one.y = 0; if (pace > 0.3 && (i === 0 || i === 2)) pat(0.05 + 0.13 * gallop, range(0.9, 1.25)); }
        // Nothing stretches for ever: a foot that is left too far behind comes along.
        const far = Math.hypot(x - one.x, z - one.z), most = 0.46;
        if (far > most) { one.x = x + (one.x - x) * most / far; one.z = z + (one.z - z) * most / far; }
      } else {
        if (one.down) { one.down = false; one.fromX = one.x; one.fromZ = one.z; one.fromY = 0; }
        const u = (t - duty) / (1 - duty), e = u * u * (3 - 2 * u);
        one.x = lerp(one.fromX, x - sin * reach, e);
        one.z = lerp(one.fromZ, z - cos * reach, e);
        one.y = Math.sin(Math.PI * u) * lerp(pace > 0.3 ? 0.06 : 0.03, 0.12, gallop);
      }
    }
  }

  /** Where a foot rests, seen from the middle of the animal: under the hip, or where it goes to sit or lie. */
  const spotOf = [0, 0];
  function place(one) {
    const { hip: h, fore, side } = one;
    spotOf[0] = h.x + side * (fore ? -0.02 * lie : 0.04 * sit + 0.07 * lie);
    spotOf[1] = h.z + (fore ? 0.02 * sit - 0.2 * lie : -0.14 * sit - 0.12 * lie);
    return spotOf;
  }

  /** The small things: a blink, the flick of an ear, a look about. */
  function looks(dt, time) {
    if (time > nextBlink) { blink = 0; nextBlink = time + (Math.random() < 0.2 ? 0.25 : range(2, 5.5)); }
    blink = Math.min(1, blink + dt / 0.17);
    if (time > nextFlick) { flicker = 1; flickSide = Math.random() < 0.5 ? 0 : 1; nextFlick = time + range(1.4, 6); }
    flicker = Math.max(0, flicker - dt / 0.38);
    if (time > nextGlance) { glance = still > 2 ? range(0.35, 0.75) * (Math.random() < 0.5 ? -1 : 1) : 0; glanceUntil = time + range(1, 2.6); nextGlance = glanceUntil + range(2.5, 7); }
    if (time > glanceUntil || still < 2) glance = 0;
  }

  /** Puts the meshes where all this says. `lookYaw` and `lookPitch` are what its head follows, seen from its trunk. */
  function draw(dt, time, lookYaw, lookPitch) {
    const { root, trunk, trunkMesh, head, eyes, ears, legs, shadow } = body;
    const beat = phase * tau, going = clamp(pace / WALK, 0, 1) * (air ? 0 : 1), trot = going * (1 - gallop), run = air ? 0 : gallop;
    root.position.set(at.x, 0, at.z); root.rotation.y = yaw;

    const breath = Math.sin(time * (1.9 + 3 * gallop));
    const rock = run * 0.13 * Math.cos(beat - 1.3) + (air ? clamp(rise / HOP, -1, 1) * 0.17 : 0);
    const raise = 0.56 * sit + 0.03 * lie + rock;
    trunk.position.y = STANDS + at.y + spring + trot * 0.011 * Math.cos(2 * beat) + run * 0.035 * Math.cos(2 * beat - 0.2) - 0.035 * sit - 0.17 * lie + 0.004 * breath * (1 - 0.5 * lie);
    trunk.rotation.set(raise, 0, trot * 0.035 * Math.sin(beat) - twist * 0.02 * going);
    const squash = clamp(spring * 1.2, -0.12, 0.1), swell = 1 + 0.011 * breath;
    trunkMesh.scale.set(swell * (1 - squash * 0.6), swell * (1 + squash), 1 - run * 0.03 * Math.cos(beat - 1.3));

    headYaw = damp(headYaw, clamp(lookYaw + glance, -0.8, 0.8), 7, dt);
    headPitch = damp(headPitch, clamp(lookPitch, -0.5, 0.45), 7, dt);
    head.rotation.set(headPitch - raise * 0.94 + spring * 0.9 + trot * 0.03 * Math.sin(2 * beat + 0.6) - 0.05 * lie, headYaw, headYaw * -0.12, 'YXZ');
    eyes.scale.y = Math.max(0.1, Math.abs(blink * 2 - 1)) * (1 - 0.28 * lie);
    const lag = clamp(-rise * 0.12, -0.25, 0.3) * (air ? 1 : 0) - run * 0.3;
    ears.forEach((ear, i) => {
      const d = i ? 1 : -1, flick = flickSide === i ? Math.sin(flicker * 3 * tau / 2) * flicker : 0;
      ear.rotation.set(-0.18 + lag * 0.8 - 0.35 * Math.abs(flick), d * (-0.55 + 0.7 * flick), d * (-0.42 - 0.2 * lag));
    });

    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    for (const one of legs) {
      const dx = one.x - at.x, dz = one.z - at.z, x = dx * cos - dz * sin, z = dx * sin + dz * cos;
      hip.copy(one.hip).applyEuler(trunk.rotation);
      hip.y += trunk.position.y;
      const lift = one.down || air ? 0 : one.y / 0.12;
      one.foot.position.set(x, one.y, z);
      one.foot.rotation.x = air ? 0.5 * clamp(at.y * 6, 0, 1) * (one.fore ? 0.6 : 1) * -1 : -0.75 * lift * (gallop + 0.5);
      leg.set(x, one.y + 0.035, z + 0.012).sub(hip);
      const length = Math.max(0.06, leg.length());
      one.leg.position.copy(hip);
      one.leg.quaternion.setFromUnitVectors(down, leg.divideScalar(length));
      const thick = 1 + 0.5 * sit * (one.fore ? 0 : 1);
      one.leg.scale.set(thick, length, thick);
    }
    const high = (1 - 0.45 * clamp(at.y / 0.8, 0, 1)) * (1 - smoothstep(at.y, 0.8, 4));
    shadow.visible = high > 0;
    shadow.scale.set(high, 1, high * (1 - 0.16 * sit));
  }

  /**
   * The camera's way back from the animal, `d` metres along it, for a look of `way` and `pitch`: from the
   * height of the visitor's own eyes down behind it. Looking up takes the camera low, but never into the
   * animal: near it stays over its back, and farther off no lower than its knees.
   */
  const spot = new T.Vector3();
  function back(d, way, pitch) {
    const flat = pitch < 0 ? d * Math.cos(pitch) : d;
    const high = Math.max(lerp(1.6, 1.22, smoothstep(d, 0, 0.7)) - Math.sin(pitch) * d, lerp(1.1, 0.42, smoothstep(d, 1, 1.9)));
    return spot.set(over.x + Math.sin(way) * flat, over.y + high, over.z + Math.cos(way) * flat);
  }
  /** How far back there is room, up to `most`. */
  function room(way, pitch, most) {
    let d = 0;
    while (d < most && !shut(back(d + 0.1, way, pitch))) d += 0.1;
    for (let step = 0.05; d < most && step > 0.002; step /= 2) if (!shut(back(d + step, way, pitch))) d += step;
    return Math.min(d, most);
  }

  /** The camera: turned exactly as the visitor looks, and as far behind as there is room for. */
  function film(dt, f, look, pitch) {
    const { camera } = hold;
    over.x = damp(over.x, at.x, 13, dt); over.z = damp(over.z, at.z, 13, dt); over.y = damp(over.y, at.y, 7, dt);
    const here = room(look, pitch, 2.9);
    // It feels to its sides as well, and begins to come closer before something is in its way.
    let soon = here;
    for (const [a, b] of FEELERS) {
      const more = 4 * Math.hypot(a, b);
      if (soon > more) soon = Math.min(soon, more + room(look + a, pitch + b, soon - more));
    }
    boom = Math.min(here, damp(boom, soon, boom > soon ? 24 : 3.5, dt));
    camera.position.copy(back(boom, look, pitch));
    camera.position.x = clamp(camera.position.x, 0.12 - HALF[0], HALF[0] - 0.12);
    camera.position.z = clamp(camera.position.z, 0.12 - HALF[1], HALF[1] - 0.12);
    camera.quaternion.fromArray(f.me.head.rotation);
    camera.fov = 60;
  }

  /** The keys, told over its back for a few seconds. */
  function tell(dt, f) {
    const { sprite, seen } = sign, [right, ahead] = f.input.move;
    // Whoever steers with no key down has a stick, and no use for this.
    if ((right !== 0 || ahead !== 0) && byStick(f.input)) since = Math.max(since, 7);
    since += dt;
    shown = damp(shown, since > 0.35 && since < 7 ? 1 : 0, 7, dt);
    if (since >= 7 && shown < 0.02) { sprite.visible = false; return; }
    sprite.visible = true;
    seen.value = shown;
    sprite.position.set(0, 0.47, -2.2).applyQuaternion(hold.camera.quaternion).add(hold.camera.position);
  }

  /** By itself: it ambles from place to place, and rests where it arrives. */
  function wander(dt, time, f) {
    wish.set(0, 0, 0);
    if (going) {
      wish.subVectors(goal, at).setY(0);
      const far = wish.length();
      if (far < 0.3 || time > until) { going = false; until = time + range(16, 34); wish.set(0, 0, 0); still = 0; }
      else wish.multiplyScalar(Math.min(0.62, far) / far);
    } else if (time > until) {
      const [x, z] = HAUNTS[Math.floor(Math.random() * HAUNTS.length)];
      goal.set(x + range(-0.4, 0.4), 0, z + range(-0.3, 0.3));
      going = true; until = time + 12;
    } else if (still > 4 && pose === 0) pose = Math.random() < 0.7 ? 1 : 2;
    // It has a friendly eye on the visitor while they are near.
    const ox = f.me.position[0] - at.x, oz = f.me.position[2] - at.z, near = Math.hypot(ox, oz);
    const off = turn(yaw, Math.atan2(-ox, -oz)), sees = !going && near > 0.5 && near < 5 && Math.abs(off) < 1.7;
    live(dt, time, false, false);
    draw(dt, time, sees ? off : 0, sees ? Math.atan2(0.9, near) : 0);
  }

  /** The visitor is themselves again and stands where the animal does: it goes a few steps ahead of them and turns its attention to the view. */
  function partWays(time, look) {
    alone = going = true; until = time + 7;
    sign.sprite.visible = false;
    let best = -Infinity;
    for (let i = -4; i <= 4; i++) {
      const way = look + i * 0.4 + 0.2, x = at.x - Math.sin(way) * 2.6, z = at.z - Math.cos(way) * 2.6;
      wish.set(x, 0, z);
      const free = pushOut(wish, way, 1) && Math.hypot(wish.x - x, wish.z - z) < 0.05 && Math.abs(x) < HALF[0] - 1.2 && z < HALF[1] - 1.2;
      const score = (free ? 10 : 0) - Math.abs(i);
      if (score > best) { best = score; goal.set(x, 0, z); }
    }
  }

  return {
    follow, purr,
    /** It is gone, and somebody else may have its body. */
    away() { body.root.visible = false; spares.push(body); },

    init() {
      if (world.isHost) return hostHalf();
      app.on('purr', (from) => herd.get(from)?.purr());
      world.set({ people: false });
      body = build();
      spares.push(twin(body));
      sign = signpost();
    },

    enter() {
      sounds ??= {
        // A soft paw on asphalt, and the low, pleased rattle a capybara makes.
        pat: sound(0.11, (t, noise) => Math.exp(-t * 46) * (noise * 1.5 + 0.5 * Math.sin(tau * (92 * t - 160 * t * t)))),
        purr: sound(PURR, (t, noise) => Math.sin(Math.PI * t / PURR) ** 0.7 * (0.5 + 0.5 * Math.sin(tau * 21 * t)) ** 3 * (0.5 * Math.sin(tau * 168 * t) + 0.24 * Math.sin(tau * 337 * t) + noise * 0.4)),
      };
      hold = control.take();
      alone = false;
      since = shown = boom = 0;
      // The first frame knows where the visitor came in.
      was.set(NaN, 0, 0);
    },

    frame(f) {
      if (world.isHost) return;
      for (const other of f.others) {
        if (!herd.has(other.id)) herd.set(other.id, capybara(spares.pop() ?? twin(body)));
        herd.get(other.id).follow(other, f.delta, f.time, f.me.position);
      }
      for (const [id, one] of herd) if (!f.others.some((other) => other.id === id)) { one.away(); herd.delete(id); }
      // One waits for whoever comes next: a page that is short of time may draw a new thing once before it has heard where it is.
      if (spares.length === 0) spares.push(twin(body));

      const dt = f.delta, [dx, dy, dz] = f.me.ray.direction, look = Math.atan2(-dx, -dz), pitch = Math.asin(clamp(dy, -1, 1));
      if (!hold?.held) {
        if (!alone) { if (Number.isNaN(was.x)) stand(0, -4.6, 0.3); partWays(f.time, look); }
        wander(dt, f.time, f);
        say(0, f.time); // the others see an animal that stands where the visitor does, and not this one
        return;
      }
      if (Number.isNaN(was.x)) {
        // Whoever walks in walks on, the way they came.
        const [vx, vy, vz] = f.me.velocity, pacing = Math.hypot(vx, vz), walks = pacing > 0.5 && f.input.move.some(Boolean);
        stand(f.me.position[0], f.me.position[2], walks ? Math.atan2(-vx, -vz) : look);
        if (walks) speed = Math.min(pacing, RUN);
        // Whoever comes in through the top falls on.
        at.y = f.me.position[1]; air = at.y > 0.02; rise = air ? vy : 0;
        over.copy(at);
      }
      const [right, ahead] = f.input.move, sin = Math.sin(look), cos = Math.cos(look);
      wish.set(right * cos - ahead * sin, 0, -right * sin - ahead * cos);
      const eager = wish.length(), run = f.input.down('ShiftLeft') || f.input.down('ShiftRight');
      // A stick pushed to its edge runs, as it does on the street.
      const fast = eager > 0.02 && (run || (eager > 0.95 && byStick(f.input)));
      if (f.input.pressed('KeyE') && !air && eager < 0.02) {
        pose = pose === 0 ? 1 : 0;
        still = 0;
        if (pose === 1) { purr(); if (world.me !== 0) app.send('purr'); }
      }
      live(dt, f.time, fast, f.input.pressed('Space'));
      // Its head goes with the visitor's look, as far as a neck goes; looked at from the front it looks back.
      // On its way it looks where it goes: from the side its long muzzle is what tells what it is.
      const off = turn(yaw, look), follows = (1 - smoothstep(Math.abs(off), 1.3, 2.4)) * lerp(0.55, 0.2, clamp(pace / WALK, 0, 1));
      draw(dt, f.time, off * follows, pitch * 0.5 * follows);
      say(pose, f.time);
      hold.player.position.copy(at);
      hold.player.yaw = yaw;
      film(dt, f, look, pitch);
      tell(dt, f);
    },

    leave() {
      // The first picture of the next visit is drawn before its first frame().
      sign.sprite.visible = body.root.visible = false;
      for (const voice of voices.splice(0)) voice.stop();
      for (const one of herd.values()) one.away();
      herd.clear();
    },
  };
}
