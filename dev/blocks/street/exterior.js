// The street from outside: what a passer-by sees who has not stepped in. A dark silhouette of the
// same corner the block's program draws inside (main.js), made from the same numbers scene.js uses:
// where the fronts stand, how many floors and bays they have, where the signs hang, the poles, the
// kerbs and the paint on the road. No rain, no wet road, no light but what glows: all of that is
// inside.
//
// It is one mesh for one entity whose box is the whole block. The street's own box is 24 m wide (x),
// 22 m high and 19 m deep (z). The origin of a module is the middle of the bottom of its box, and
// that is the origin of the program's frame too, so a thing stands in the same place seen from
// outside and from within. scene.js measures from the middle of the main street, which lies at
// STREET from here: everything below is written in scene.js's numbers and drawn after one push to
// STREET.
//
// The program turns the street in the block's box by three quarter turns (`TURN` in main.js), and
// the scene file says the same number as `params.turns`. An entity's box does not turn with it, so
// the turn is made here and not by a `rotation` in the scene file: the scene file declares the box
// as it stands in the block (19 x 22 x 24 m for an odd number of turns), and this module turns what
// it draws and reads the box's width and depth the other way round.
//
// The street goes on past the box on every side and the box cuts it: of the buildings north of the
// road the part inside is drawn, and of the two south of it only their fronts, which stand half a
// metre inside the box's south wall.
const STREET = [1, 0, 4.5];

// The storeys, as scene.js has them: the ground floor, each floor above it, and the parapet.
const GROUND = 3.5, FLOOR = 2.9, PARAPET = 0.5;

// The six fronts that stand in the box. `ox`, `oz` and `turn` (in quarter turns) place a front as
// scene.js's facade() does: it runs along its own x from its origin and faces its own +z.
const FRONTS = [
  { ox: -14, oz: -4.5, turn: 0, W: 11.8, floors: 5, tint: 0x8f8a80, shop: 'konbini', signs: [[0.5, 4.2, 0.62, 2.6, 0xff3030]] },
  { ox: -2.2, oz: -4.5, turn: 1, W: 9.5, floors: 5, tint: 0x8f8a80, balcony: true, shop: 'bar', signs: [[3.2, 3.4, 0.62, 1.6, 0x22e080], [7.5, 2.6, 0.62, 2.2, 0x8a50ff]] },
  { ox: 2.2, oz: -4.5, turn: 0, W: 11.8, floors: 3, tint: 0x9a8e7a, balcony: true, shop: 'izakaya', signs: [[11.2, 2.2, 0.62, 2.0, 0xffb050]] },
  { ox: 2.2, oz: -14, turn: -1, W: 9.5, floors: 3, tint: 0x9a8e7a, signs: [[6.4, 1.8, 0.62, 2.4, 0xffc030], [2.0, 3.0, 0.62, 1.5, 0xff5020]] },
  { ox: 0, oz: 4.5, turn: 2, W: 14, floors: 4, tint: 0x7c8790, balcony: true, signs: [[4.0, 2.4, 0.8, 1.0, 0x60ffa0]] },
  { ox: 14, oz: 4.5, turn: 2, W: 14, floors: 6, tint: 0x8d7f78, signs: [[9.0, 3.0, 0.62, 3.4, 0x80c8ff]] },
];

// The bodies behind the fronts north of the road, as [x0, x1, z0, z1, height, tint].
const BODIES = [[-14, -2.2, -14, -4.5, 5, 0x8f8a80], [2.2, 14, -14, -4.5, 3, 0x9a8e7a]];

// The utility poles, and which way the lamp on each points (null: no lamp).
const POLES = [[-2.9, -3.75, 0.9], [9.5, 3.75, Math.PI + 0.6], [-11.5, 3.75, -0.8], [2.9, -12.5, Math.PI], [13.5, -3.75, null]];

const WINDOW_LIGHT = [0xffd98a, 0xffe9b8, 0xcfe6ff, 0xffb070, 0xe8f0d8];

export function build(mesh, entity) {
  const turns = (((entity.params?.turns ?? 0) % 4) + 4) % 4;
  const [w, d] = turns % 2 ? [entity.size[2], entity.size[0]] : [entity.size[0], entity.size[2]];
  // What is drawn is kept a centimetre inside the box, in scene.js's numbers.
  const keep = 0.01;
  const X0 = -w / 2 - STREET[0] + keep, X1 = w / 2 - STREET[0] - keep, Z0 = -d / 2 - STREET[2] + keep, Z1 = d / 2 - STREET[2] - keep;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // A box between two corners, cut at the block's walls. Nothing is drawn of one that lies outside.
  const solid = (x0, x1, y0, y1, z0, z1, style) => {
    const ax = clamp(Math.min(x0, x1), X0, X1), bx = clamp(Math.max(x0, x1), X0, X1), az = clamp(Math.min(z0, z1), Z0, Z1), bz = clamp(Math.max(z0, z1), Z0, Z1);
    if (bx - ax < 0.005 || bz - az < 0.005) return;
    mesh.box((ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2, bx - ax, y1 - y0, bz - az, style);
  };
  // A point of a front, from the front's own x, y and z (z is out of the wall).
  const place = (f, x, y, z) => {
    const c = [1, 0, -1, 0][(f.turn + 4) % 4], s = [0, 1, 0, -1][(f.turn + 4) % 4];
    return [f.ox + x * c + z * s, y, f.oz - x * s + z * c];
  };
  // A box on a front, between two of its own corners.
  const onFront = (f, x0, x1, y0, y1, z0, z1, style) => { const a = place(f, x0, y0, z0), b = place(f, x1, y1, z1); solid(a[0], b[0], y0, y1, a[2], b[2], style); };

  mesh.push(0, 0, 0, (turns * Math.PI) / 2);
  mesh.push(...STREET);

  // The road, with its paint: the edge lines, the dashes down the middle, the two crossings and the
  // stop line in the alley. Then the sidewalks.
  solid(-99, 99, 0, 0.02, -99, 99, 0x0a0c11);
  const paint = { colour: 0x9a9a92, shade: 0.55 };
  solid(-99, -2.4, 0.02, 0.03, -2.72, -2.6, paint); solid(2.4, 99, 0.02, 0.03, -2.72, -2.6, paint); solid(-99, 99, 0.02, 0.03, 2.6, 2.72, paint);
  for (let x = -20; x < 20; x += 3) if (x < 2.5 || x > 7) solid(x, x + 1.6, 0.02, 0.03, -0.06, 0.06, paint);
  for (let z = -2.4; z < 2.5; z += 0.9) solid(3.4, 6.4, 0.02, 0.03, z, z + 0.45, paint);
  for (let x = -1.5; x < 1.6; x += 0.9) solid(x, x + 0.45, 0.02, 0.03, -4.9, -3.3, paint);
  solid(-1.6, 1.6, 0.02, 0.03, -6.0, -5.7, paint);
  const paver = { colour: 0x77756f, shade: 0.3 };
  for (const [x0, x1, z0, z1] of [[-15, 15, 3.0, 4.5], [-15, -2.0, -4.5, -3.0], [2.0, 15, -4.5, -3.0], [-2.2, -1.6, -15, -4.5], [1.6, 2.2, -15, -4.5]]) solid(x0, x1, 0, 0.15, z0, z1, paver);

  // The masses. North of the road a building is as deep as the box lets it be; south of it a front is
  // a wall half a metre deep, because the rest of its building is outside.
  for (const [x0, x1, z0, z1, floors, tint] of BODIES) solid(x0, x1, 0, GROUND + floors * FLOOR + PARAPET, z0, z1, { colour: tint, shade: 0.13 });
  for (const f of FRONTS) if (f.turn === 2) onFront(f, 0, f.W, 0, GROUND + f.floors * FLOOR + PARAPET, 0, -0.45, { colour: f.tint, shade: 0.13 });
  // The water tank on the roof of the izakaya's building.
  mesh.rod([6, 12.6, -8], [6, 14.3, -8], 0.9, { colour: 0x6a7074, shade: 0.25 }, { sides: 12 });

  for (const f of FRONTS) {
    // The windows, bay by bay and floor by floor as facade() cuts them. Four in ten are lit there
    // too; which ones is the interior's own draw, so the lit ones here are not the same ones.
    const bays = Math.max(2, Math.round(f.W / 2.6)), bay = f.W / bays;
    for (let floor = 0; floor < f.floors; floor++) for (let b = 0; b < bays; b++) {
      const door = f.balcony === true && b % 2 === 0, ww = door ? 1.5 : 1.4, wh = door ? 2.05 : 1.25;
      const x = b * bay + (bay - ww) / 2, y = GROUND + floor * FLOOR + (door ? 0.12 : 0.95), lit = entity.random() < 0.42;
      const colour = WINDOW_LIGHT[Math.floor(entity.random() * WINDOW_LIGHT.length)], shade = 0.45 + entity.random() * 0.5;
      const pane = lit ? { colour, kind: 'glow', shade } : 0x06080c;
      onFront(f, x, x + ww, y, y + wh, 0, 0.03, pane);
      // A front south of the road is all there is of its building, and its back is the block's wall
      // on that side: the same windows show there, so that it is a house from behind too.
      if (f.turn === 2) onFront(f, x, x + ww, y, y + wh, -0.48, -0.45, pane);
      if (door) onFront(f, b * bay + 0.14, (b + 1) * bay - 0.14, y - 0.12, y + 0.02, 0, 0.96, { colour: f.tint, shade: 0.2 });
    }
    // The signs: lit boxes that stick out of the wall, each in the colour of the light it throws.
    for (const [x, y, sw, sh, colour] of f.signs) onFront(f, x - 0.08, x + 0.08, GROUND + y - sh / 2, GROUND + y + sh / 2, 0.15, 0.15 + sw, { colour, kind: 'glow', shade: 0.9 });

    // The shops on the ground floor, as flat lit shapes.
    if (f.shop === 'konbini') {
      onFront(f, 0.4, f.W - 0.4, 0.3, GROUND - 0.85, 0, 0.03, { colour: 0xcfeedd, kind: 'glow', shade: 0.5 });      // the lit shop behind its glass
      onFront(f, 0.2, f.W - 0.2, GROUND - 0.75, GROUND, 0, 0.26, { colour: 0xf4f7f2, kind: 'glow', shade: 0.7 });   // the sign band
      onFront(f, 0.2, f.W - 0.2, GROUND - 0.2, GROUND - 0.1, 0.26, 0.27, { colour: 0x12a35a, kind: 'glow' });
      onFront(f, 0.2, f.W - 0.2, GROUND - 0.65, GROUND - 0.55, 0.26, 0.27, { colour: 0xf08a1c, kind: 'glow' });
    } else if (f.shop === 'bar') {
      onFront(f, 1.9, 2.3, 2.45, 3.05, 0.04, 0.07, { colour: 0xff2bd6, kind: 'glow' });                               // the glass in neon
      onFront(f, 2.5, 3.5, 2.5, 3.0, 0.04, 0.07, { colour: 0x35f0ff, kind: 'glow' });                                 // BAR
      onFront(f, 1.8, 3.6, 2.3, 2.36, 0.04, 0.07, { colour: 0xff2bd6, kind: 'glow' });
      onFront(f, 3.1, 4.7, 1.2, 2.1, 0, 0.03, { colour: 0x8a50c8, kind: 'glow', shade: 0.5 });
    } else if (f.shop === 'izakaya') {
      const mid = f.W * 0.42;
      onFront(f, mid - 0.95, mid + 0.95, 0.3, 2.35, 0, 0.03, { colour: 0xffe0a8, kind: 'glow', shade: 0.85 });        // the paper door
      for (const side of [-1.45, 1.45]) { const p = place(f, mid + side, 2.0, 0.5); mesh.sphere(p[0], p[1], p[2], 0.3, 0.34, 0.3, { colour: 0xff4a22, kind: 'glow', shade: 0.8 }, 10, 6); }
    }
  }

  // The poles, and a lamp where one has it: an arm and the lit face of its head.
  for (const [x, z, lamp] of POLES) {
    if (x < X0 + 0.2 || x > X1 - 0.2 || z < Z0 + 0.2 || z > Z1 - 0.2) continue;
    mesh.rod([x, 0, z], [x, 9.2, z], 0.17, { colour: 0x6c6a64, shade: 0.3 }, { sides: 8, top: 0.11 });
    mesh.beam([x - 0.8, 8.7, z + 0.14], [x + 0.8, 8.7, z + 0.14], 0.09, 0.09, { colour: 0x74787c, shade: 0.3 });
    if (lamp === null) continue;
    const dx = Math.cos(lamp), dz = Math.sin(lamp);
    mesh.beam([x, 5.6, z], [x + dx * 1.7, 6.2, z + dz * 1.7], 0.06, 0.06, { colour: 0x7c8084, shade: 0.3 });
    mesh.sphere(x + dx * 1.9, 6.12, z + dz * 1.9, 0.26, 0.06, 0.26, { colour: 0xdfeaff, kind: 'glow' }, 8, 4);
  }

  // The vending machines: a body in its paint and the lit window of its front.
  for (const [x, z, side, colour] of [[-4.6, 4.05, 'north', 0xd8dde2], [-5.7, 4.05, 'north', 0xb81c1c], [1.75, -9.2, 'west', 0x1c4fa8]]) {
    const across = side === 'north';
    solid(x - (across ? 0.5 : 0.36), x + (across ? 0.5 : 0.36), 0.15, 1.98, z - (across ? 0.36 : 0.5), z + (across ? 0.36 : 0.5), { colour, shade: 0.3 });
    if (across) solid(x - 0.38, x + 0.38, 0.87, 1.75, z - 0.38, z - 0.36, { colour: 0xcfe6ff, kind: 'glow', shade: 0.8 });
    else solid(x - 0.38, x - 0.36, 0.87, 1.75, z - 0.38, z + 0.38, { colour: 0xbfe0ff, kind: 'glow', shade: 0.8 });
  }

  // The bollards along both kerbs, each with its orange band.
  for (let x = -13; x <= 13; x += 2.2) for (const z of [3.2, -3.2]) {
    if ((Math.abs(x) < 2.4 && z < 0) || x + 0.3 < X0 + 0.1 || x + 0.3 > X1 - 0.1) continue;
    mesh.rod([x + 0.3, 0.15, z], [x + 0.3, 0.98, z], 0.055, { colour: 0xd8d8d0, shade: 0.35 }, { sides: 6 });
    mesh.rod([x + 0.3, 0.75, z], [x + 0.3, 0.85, z], 0.06, { colour: 0xe64a0c, kind: 'glow', shade: 0.7 }, { sides: 6, cap: false });
  }

  mesh.pop();
  mesh.pop();
}
