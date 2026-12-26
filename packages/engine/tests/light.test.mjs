// The light of the street: the solids it is followed through, what is baked of it, what glows, and which tiles are asked
// for when. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { Building, MOST_LAMPS, MOST_LIGHT, work } = await import('../extras/light/LightSolids.ts');
const { shares } = await import('../extras/light/Glows.ts');
const { LightBaker, moonlight } = await import('../extras/light/LightBake.ts');
const { GLOW, glowsOf } = await import('../extras/light/glowsOf.ts');
const { packSolids, readSolids } = await import('../extras/light/lightWire.ts');
const { FULL, HAZE_FULL, HAZE_SIDE, LAMP_HAZE, LAMP_HAZE_THIN, LAMP_HEIGHT, LAYERS, MOON, OPEN, RINGS, TILE } = await import('../extras/light/lightGrid.ts');
const { StreetLight } = await import('../extras/light/StreetLight.ts');
const { ShapeGeometry } = await import('../extras/block/ClientShapeGeometry.ts');
const { ClientLight } = await import('../systems/ClientLight.ts');
const { bakeHeaven, SKY_DISC, HORIZON } = await import('../extras/world/sky.ts');
const { createLamps, lampsAround } = await import('../extras/world/lamps.ts');
const { Haze } = await import('../extras/light/Haze.ts');
const { land } = await import('../extras/world/relief.ts');
const { raiseCountry } = await import('../extras/world/land.ts');

const MATTE = 0, EMISSIVE = 3, WINDOWS = 4, ROOMS = 5;
const box = (x, y, z, w, h, d, finish = MATTE, colour = 0xffffff) => ({ kind: 0, finish, colour, values: [x, y, z, w, h, d] });
const dice = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

/** One of each kind of solid, the leaning ones leaning. */
const KINDS = {
  box: box(1, 3, -2, 4, 6, 2),
  beam: { kind: 1, finish: 0, colour: 0xffffff, values: [-2, 1, -1, 3, 5, 2, 1.2, 0.8] },
  drum: { kind: 2, finish: 0, colour: 0xffffff, values: [0, 0.5, 0, 1, 5, 1.5, 2, 1] },
  ball: { kind: 3, finish: 0, colour: 0xffffff, values: [0, 3, 0, 2, 3, 1.5] },
  prism: { kind: 4, finish: 0, colour: 0xffffff, values: [0, 4, -3, -2, 3, -2, 3, 0, 0, 0, 0, 3, -3, 3] },
};

test('a ray meets a solid where its triangles are, from any side, and finds the way it faces', () => {
  const caster = new T.Raycaster(), origin = new T.Vector3(10, 0, -7);
  for (const [name, shape] of Object.entries(KINDS)) {
    const { geometry, matrix } = new ShapeGeometry().place(shape, origin, true);
    const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial());
    mesh.matrixWorld.copy(matrix);
    const building = new Building([shape], origin.x, origin.z);
    // A round one is drawn with corners, so near its edges a ray may meet another side of it, or nothing.
    const round = name === 'drum' || name === 'ball', random = dice(name.length);
    let met = 0, apart = 0;
    for (let i = 0; i < 1500; i++) {
      const [up, turn] = [random() * 2 - 1, random() * 2 * Math.PI], flat = Math.sqrt(1 - up * up);
      const way = new T.Vector3(Math.cos(turn) * flat, up, Math.sin(turn) * flat);
      const from = new T.Vector3(10 + (random() - 0.5) * 5, 3 + (random() - 0.5) * 5, -7 + (random() - 0.5) * 5).addScaledVector(way, -14);
      caster.set(from, way);
      const [there] = caster.intersectObject(mesh);
      const hit = { distance: 60, solid: -1, building: null, nx: 0, ny: 0, nz: 0 };
      const found = building.cast(...from, ...way, hit);
      assert.equal(building.cast(...from, ...way, { ...hit, distance: 60 }, true), found);
      if (there && found) {
        met++;
        const normal = there.face.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(matrix)), steep = Math.abs(normal.dot(way));
        const same = Math.abs(there.distance - hit.distance) < (round ? 0.12 : 0.001) / steep + 0.001 && new T.Vector3(hit.nx, hit.ny, hit.nz).dot(normal) > (round ? 0.9 : 0.999);
        if (!same) apart++;
      } else if (there || found) apart++;
    }
    assert.ok(met > 300, `${name}: ${met}`);
    assert.ok(apart <= (round ? 75 : 2), `${name}: ${apart} of ${met}`);
  }
});

test('a place knows how far it is from a solid and which way leads out', () => {
  for (const [name, shape] of Object.entries(KINDS)) {
    const building = new Building([shape], 0, 0), random = dice(5), out = new Float64Array(3);
    for (let i = 0; i < 800; i++) {
      const at = [(random() - 0.5) * 9, random() * 8, (random() - 0.5) * 9];
      const d = building.distance(...at, 2, out);
      if (d >= 2) continue;
      // A step along it, a little more than as far as the surface is, leads to the other side.
      const [x, y, z] = at.map((n, k) => n - out[k] * (d + Math.sign(d) * 0.3));
      const beyond = building.distance(x, y, z, 2, new Float64Array(3));
      if (Math.abs(d) > 0.05 && Math.abs(d) < 0.5) assert.ok(beyond * d < 0, `${name}: ${d} and then ${beyond}`);
      assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-6, name);
    }
  }
});

test('a place right on a wall is led out of it the way the wall faces, whatever the wall is drawn with', () => {
  const corners = [-4, -4, 4, -4, 4, 4, -4, 4], back = [-4, -4, -4, 4, 4, 4, 4, -4];
  for (const shape of [box(0, 5, 0, 8, 10, 8), ...[corners, back].map((plan) => ({ kind: 4, finish: MATTE, colour: 0xffffff, values: [0, 10, ...plan] }))]) {
    const building = new Building([shape], 0, 0), out = new Float64Array(3);
    for (const [x, z] of [[1, -4], [1, 4], [-4, 1], [4, 1]]) {
      assert.ok(Math.abs(building.distance(x, 3, z, 1, out)) < 1e-9);
      assert.deepEqual([...out].map((n) => n + 0), [x / 4 | 0, 0, z / 4 | 0], `kind ${shape.kind} at ${x}, ${z}`);
    }
  }
  // The shaded side of a house, its wall in the middle of a cell, is as dark drawn in either way.
  const [boxed, drawn] = [box(4, 5, 5.125, 30, 10, 5.75), { kind: 4, finish: MATTE, colour: 0xffffff, values: [0, 10, -11, 2.25, 19, 2.25, 19, 8, -11, 8] }].map((shape) => {
    const baker = new LightBaker();
    baker.set('house', [shape], 0, 0);
    return baker.bake(0, 0, 0);
  });
  assert.ok(drawn.every((n, at) => Math.abs(n - boxed[at]) <= 2), 'to within a shade');
  assert.equal(cell(drawn, 8, 4, 6).moon, 0);
});

/** What a cell of a tile holds, as light and as how much of the moon is seen. */
function cell(bytes, i, k, layer) {
  const at = ((layer * TILE + k) * TILE + i) * 4;
  return { light: [0, 1, 2].map((c) => (bytes[at + c] / 255) ** 2 * FULL), moon: bytes[at + 3] / 255 };
}

test('open ground has the light that every surface had before there was any of this', () => {
  const baker = new LightBaker();
  RINGS.forEach(({ layers }, ring) => {
    const bytes = baker.bake(ring, 0, 0);
    assert.equal(bytes.length, TILE * TILE * layers * 4);
    const { light, moon } = cell(bytes, 7, 7, 0);
    assert.equal(moon, 1);
    light.forEach((got, c) => assert.ok(Math.abs(got - OPEN[c]) < 0.02, `${got} for ${OPEN[c]}`));
    const air = cell(bytes, 7, 7, 3);
    assert.equal(air.moon, 1);
    air.light.forEach((got, c) => assert.ok(Math.abs(got - OPEN[c]) < 0.005, 'a building that comes later stands in the open until its light is there'));
  });
  // A wall in the open is as bright as it always was, whichever way it faces.
  for (let facing = 0; facing <= 1; facing += 0.1) assert.ok(Math.abs(Math.sqrt(OPEN[1] + moonlight(facing)) - (0.64 * facing + 0.27)) < 0.001);
});

test('a wall takes the moon and light from what is behind it', () => {
  const baker = new LightBaker();
  // A wall along x at z = 4, and a red sign on its side towards low z.
  baker.set('wall', [box(0, 4, 0, 30, 8, 0.6), box(0, 2, -0.7, 4, 1, 0.1, EMISSIVE, 0xff2010)], 4, 4);
  const bytes = baker.bake(0, 0, 0);
  // The moon stands over high z, so the shadow is on the sign's side.
  assert.ok(MOON[2] > 0);
  const before = cell(bytes, 8, 5, 0), behind = cell(bytes, 8, 11, 0);
  assert.equal(before.moon, 0);
  assert.equal(behind.moon, 1);
  assert.ok(before.light[0] > 4 * before.light[1] && before.light[0] > 0.25, `${before.light}`);
  assert.ok(behind.light[0] < behind.light[2], `none of the red comes through: ${behind.light}`);
  // A black wall gives nothing back, and hides a part of the sky, the more the nearer one is.
  baker.set('wall', [box(0, 4, 0, 30, 8, 0.6, MATTE, 0)], 4, 4);
  const dark = baker.bake(0, 0, 0), [close, off] = [10, 15].map((k) => cell(dark, 8, k, 0).light[1]);
  assert.ok(close < off && off < OPEN[1] + 0.01, `${close} and ${off}`);
  assert.deepEqual(new LightBaker().bake(0, 0, 0), new LightBaker().bake(0, 0, 0));
  baker.set('wall', null);
  assert.deepEqual(baker.bake(0, 0, 0), new LightBaker().bake(0, 0, 0));
});

test('neighbouring cells of an open wall have the same light, and the edge of a shadow is no step', () => {
  const baker = new LightBaker();
  // A long wall that faces the moon, and a post before it that the moon throws on it.
  baker.set('wall', [box(0, 8, -20, 60, 16, 1, 0, 0xffffff)], 0, 0);
  const row = (layer) => {
    const cells = [];
    for (let tx = -1; tx < 1; tx++) {
      const bytes = baker.bake(0, tx, -3);
      // The wall ends at z = -19.5, where the tile's cells begin that are 9 along z from -24.
      for (let i = 0; i < TILE; i++) cells.push(bytes.slice(((layer * TILE + 9) * TILE + i) * 4, ((layer * TILE + 9) * TILE + i) * 4 + 4));
    }
    return cells;
  };
  const plain = row(9);
  for (let i = 1; i < plain.length; i++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(plain[i][c] - plain[i - 1][c]) <= 3, `${i}: ${plain[i - 1]} and ${plain[i]}`);
  assert.ok(plain.every((cell) => cell[3] === 255));
  baker.set('post', [box(0, 10, -16, 2, 20, 2, 0, 0xffffff)], 0, 0);
  const moons = row(9).map((cell) => cell[3]);
  assert.ok(Math.min(...moons) < 30, `${moons}`);
  assert.ok(moons.some((moon) => moon > 40 && moon < 215), `${moons}`);
});

test('light comes back from a wall in its colour, and a lamp lights the ground under it', () => {
  const bounce = (colour) => {
    const baker = new LightBaker();
    baker.set('wall', [box(0, 5, 0, 20, 10, 1, MATTE, colour)], 4, 9);
    baker.posts([4, 5]);
    return cell(baker.bake(0, 0, 0), 8, 14, 0).light;
  };
  const [red, blue] = [bounce(0xff2020), bounce(0x2020ff)];
  assert.ok(red[0] / red[2] > 1.15 * blue[0] / blue[2], `${red} and ${blue}`);
  const baker = new LightBaker();
  baker.posts([4, 4]);
  const under = cell(baker.bake(0, 0, 0), 8, 8, 0).light, off = cell(baker.bake(0, 1, 0), 15, 8, 0).light;
  assert.ok(under[0] > 0.4 && under[0] > 2 * under[2], `${under}`);
  assert.ok(off[0] < under[0] / 4);
});

test('a long line close to the ground lights it evenly all along, however it is cut into parts', () => {
  const along = (shapes) => {
    const baker = new LightBaker();
    baker.set('line', shapes, 0, 0);
    // The ground 0.75 m from the line, over the 12 m around its middle.
    const cells = [];
    for (const tx of [-1, 0]) {
      const bytes = baker.bake(0, tx, 0);
      for (let i = 0; i < TILE; i++) cells.push(cell(bytes, i, 1, 0).light[0]);
    }
    return cells.slice(4, 28);
  };
  // A thin one, taken in parts of 2 m, and the side of a flat box, in parts of 4 m.
  for (const shapes of [[box(0, 0.3, 0, 40, 0.1, 0.1, EMISSIVE)], [box(0, 0.1, -10, 40, 0.14, 20, EMISSIVE)]]) {
    const cells = along(shapes), [least, most] = [Math.min(...cells), Math.max(...cells)];
    assert.ok(least > 2 * OPEN[0], `it is lit at all: ${cells}`);
    assert.ok(most < 1.2 * least, `${cells}`);
  }
});

test('what is inside another solid shines on nobody, and a line sunk in a wall shines from where it comes out', () => {
  const light = ({ far }) => far.reduce((sum, lamp) => sum + lamp.r, 0);
  const body = box(0, 5, 0, 10, 10, 10), plate = (out) => box(0, 5, 0, 10 + out, 0.1, 10 + out, EMISSIVE);
  assert.equal(light(new Building([body, box(1, 5, 0, 4, 4, 4, EMISSIVE), box(0, 2, 0, 6, 0.1, 0.1, EMISSIVE)], 0, 0)), 0);
  assert.equal(new Building([body, box(1, 5, 0, 4, 4, 4, EMISSIVE)], 0, 0).bright.length, 0);
  // Of a plate through the whole body only the rim is left, on each of its four sides.
  const rim = new Building([body, plate(0.04)], 0, 0).lamps[0];
  assert.ok(rim.length >= 4 && rim.every(({ x, z, ny }) => ny === 0 && Math.max(Math.abs(x), Math.abs(z)) > 5), JSON.stringify(rim.map(({ x, y, z }) => [x, y, z])));
  assert.ok(light(new Building([body, plate(0.04)], 0, 0)) < light(new Building([plate(0.04)], 0, 0)) / 10);
  // Its middle is 2 cm deep in the wall.
  const sunk = new Building([body, box(0, 3, 4.98, 1.4, 0.2, 0.2, EMISSIVE)], 0, 0);
  assert.equal(sunk.lamps[0].length, 1);
  assert.ok(sunk.lamps[0][0].z > 5 && sunk.lamps[0][0].z < 5.1, `${sunk.lamps[0][0].z}`);
  // A post before the middle of a pane does not put it out.
  const pane = new Building([box(0, 5, 0, 3, 3, 0.4, EMISSIVE), box(0, 5, 0.3, 0.4, 8, 0.4)], 0, 0).lamps[0].filter(({ nz }) => nz > 0);
  assert.ok(pane.length === 1 && Math.abs(pane[0].x) > 0.2, JSON.stringify(pane.map(({ x, y, z }) => [x, y, z])));
});

test('open rooms light the street as windows do, in their own colour or in one that stands in for the light of the city', () => {
  const lit = (finish, colour) => new Building([box(0, 14, 0, 16, 28, 16, finish, colour)], 0, 0).lamps[0];
  const sum = (lamps) => ['r', 'g', 'b'].map((c) => lamps.reduce((all, lamp) => all + lamp[c], 0));
  const amber = lit(ROOMS, 0xff8020);
  assert.deepEqual(amber, lit(WINDOWS, 0xff8020));
  // The roof is dark.
  assert.ok(amber.length > 0 && amber.every(({ ny }) => ny === 0));
  const [r, g, b] = sum(lit(ROOMS, 0xffffff)), white = sum(lit(WINDOWS, 0xffffff));
  assert.ok(Math.min(r, g, b) > 0 && Math.max(r, g, b) < Math.max(...white), `${[r, g, b]} and ${white}`);
});

test('a lamp far off has its pool of light still, however many others there are', () => {
  const pool = (places) => {
    const baker = new LightBaker();
    baker.posts(places);
    const bytes = baker.bake(2, 0, 0);
    // The last lamp stands in the fifth cell of 8 m along x and along z.
    return [4, 5].map((i) => cell(bytes, i, 4, 0).light[0] - OPEN[0]);
  };
  const [under, beside] = pool([36, 36]);
  assert.ok(under > 0.4 && under > 4.5 * beside, `${under} and ${beside}`);
  // At the other end of the tile, too far off to be seen here.
  const [among] = pool([...Array.from({ length: 1000 }, () => [124, 124]).flat(), 36, 36]);
  assert.ok(among > 0.9 * under, `${among} for ${under}`);
});

test('however a building is drawn, it has no more lights and gives no more light than others do', () => {
  const grid = (each) => Array.from({ length: 512 }, (_, i) => each((i % 23) * 2.4 - 26, Math.floor(i / 23) * 2.4 - 26));
  const outsides = {
    panes: Array.from({ length: 512 }, (_, i) => box(0, 32, i * 0.25 - 64, 127, 63, 0.1, i % 2 ? WINDOWS : EMISSIVE)),
    poles: Array.from({ length: 512 }, (_, i) => box((i % 32) * 4 - 62, 32, Math.floor(i / 32) * 8 - 60, 0.1, 64, 0.1, EMISSIVE)),
    drums: grid((x, z) => ({ kind: 2, finish: EMISSIVE, colour: 0xffffff, values: [x, 1, z, x, 59, z, 1, 1] })),
    prisms: grid((x, z) => ({ kind: 4, finish: EMISSIVE, colour: 0xffffff, values: [1, 59, ...Array.from({ length: 24 }, (_, k) => (k % 2 ? z : x) + (k % 2 ? Math.sin : Math.cos)((k >> 1) * Math.PI / 6))] })),
    cube: [box(0, 30, 0, 56, 60, 56, EMISSIVE)],
  };
  for (const [name, shapes] of Object.entries(outsides)) {
    const { lamps, bright } = new Building(shapes, 0, 0);
    lamps.forEach((level, i) => {
      assert.ok(level.length > 0 && level.length <= MOST_LAMPS[i], `${name}: ${level.length} at ${i}`);
      const light = level.reduce((sum, { r, g, b }) => sum + Math.max(r, g, b), 0);
      assert.ok(light <= MOST_LIGHT * 1.001, `${name}: ${light}`);
    });
    assert.ok(bright.reduce((sum, { r }) => sum + r, 0) <= MOST_LIGHT * 1.001, `${name}: what glows is as much dimmer`);
  }
  // A house with a sign is as bright as it is.
  const [sign] = new Building([box(0, 3, 0, 4, 1, 0.2, EMISSIVE)], 0, 0).bright, [same] = new Building([box(0, 3, 0, 4, 1, 0.2, EMISSIVE), box(50, 3, 0, 4, 1, 0.2, EMISSIVE)], 0, 0).bright;
  assert.equal(sign.r, same.r);
});

test('a large sign lights the ground less and less going away from it, with no edge where its light is taken in larger parts', () => {
  for (const [w, h, finish] of [[14, 8, EMISSIVE], [40, 30, EMISSIVE], [30, 30, WINDOWS]]) {
    const baker = new LightBaker();
    baker.set('sign', [box(0, h / 2 + 1, 0, w, h, 0.5, finish)], 0, 0);
    // From 4 m on, in the finest box and in the next.
    const along = (ring, tiles) => Array.from({ length: tiles }, (_, tz) => {
      const bytes = baker.bake(ring, 0, tz);
      return Array.from({ length: TILE }, (_, k) => bytes[k * TILE * 4]);
    }).flat();
    const [fine, coarse] = [along(0, 8), along(1, 3)];
    for (let k = 9; k < fine.length; k++) assert.ok(fine[k] <= fine[k - 1] + 1 && fine[k] >= fine[k - 1] - 7, `${w} m wide: ${fine[k - 1]} and then ${fine[k]} at ${k / 2} m`);
    for (let k = 6; k < 31; k++) assert.ok(Math.abs(coarse[k] - fine[k * 4 + 2]) <= 3, `${w} m wide: ${coarse[k]} and ${fine[k * 4 + 2]} at ${k * 2} m`);
  }
});

test('beams and footprints that every ray has to be tried against hold up a tile no more than a few times as long as a dense street', () => {
  const beams = Array.from({ length: 512 }, (_, i) => {
    const [x, z, y] = [Math.cos(i * 2.4) * 27, Math.sin(i * 2.4) * 27, 1 + (i % 58)];
    return { kind: 1, finish: i % 2 ? EMISSIVE : MATTE, colour: 0xffffff, values: [x, y, z, -x, 59 - y, -z, 0.3, 0.3] };
  });
  // Thin ones of 16 corners that all cross in the middle, where there is no room between them.
  const blades = Array.from({ length: 364 }, (_, i) => {
    const turn = i / 364 * Math.PI, [x, z] = [Math.cos(turn), Math.sin(turn)];
    const corners = Array.from({ length: 16 }, (_, k) => [Math.cos(k * Math.PI / 8) * 27, Math.sin(k * Math.PI / 8) * 0.3]).flatMap(([u, w]) => [x * u - z * w, z * u + x * w]);
    return { kind: 4, finish: i % 2 ? EMISSIVE : MATTE, colour: 0xffffff, values: [0, 58, ...corners] };
  });
  for (const [name, shapes] of Object.entries({ beams, blades })) {
    const before = work.done, baker = new LightBaker();
    baker.set(name, shapes, 0, 0);
    assert.ok(work.done - before < 2e6, `${name}: ${work.done - before} for its lights`);
    for (const ring of [0, 1]) {
      const bytes = baker.bake(ring, 0, 0);
      assert.ok(baker.tests > 3e6 && baker.tests < 7e6, `${name}: ${baker.tests} in box ${ring}`);
      if (name === 'beams') assert.ok(bytes.some((n, at) => at % 4 < 3 && n > 60), 'and it is lit all the same');
    }
  }
});

test('solids come through the wire as they were', () => {
  const shapes = Object.values(KINDS).map((shape, i) => ({ ...shape, finish: i, colour: 0x123456 * (i + 1) & 0xffffff }));
  assert.deepEqual(readSolids(packSolids(shapes)), shapes.map((shape) => ({ ...shape, values: [...Float32Array.from(shape.values)] })));
  assert.deepEqual(readSolids(packSolids([])), []);
});

test('what shines glows, letters together and a wall of windows not at all, within what a building may cover', () => {
  const glows = (shapes) => {
    const { bright, box: bounds } = new Building(shapes, 0, 0), all = glowsOf(bright, bounds);
    return Array.from({ length: all.length / GLOW }, (_, i) => [...all.subarray(i * GLOW, i * GLOW + GLOW)]);
  };
  assert.equal(glows([box(0, 10, 0, 10, 20, 10, WINDOWS, 0xffcc88), box(0, 21, 0, 3, 1, 3)]).length, 0);
  const [tube, ...more] = glows([box(0, 5, 0, 8, 0.1, 0.1, EMISSIVE, 0x00ff80)]);
  assert.equal(more.length, 0);
  assert.ok(Math.abs(tube[8]) > 3.8 && tube[9] === 0 && tube[11] === 0, 'as long as the tube, and seen from all around');
  assert.ok(tube[5] === 1 && tube[4] === 0, 'in its colour');
  // Ten letters within 2 m.
  const letters = glows(Array.from({ length: 10 }, (_, i) => box(0.1 + i * 0.2, 0.7, 0.2, 0.12, 0.2, 0.05, EMISSIVE)));
  assert.equal(letters.length, 1);
  const crowd = Array.from({ length: 500 }, (_, i) => box((i % 25) * 6, 2 + Math.floor(i / 25) * 6, 0, 3, 3, 0.4, EMISSIVE));
  const many = glows([box(72, 60, -5, 150, 120, 9), ...crowd]);
  const covered = many.reduce((sum, [, , , reach, , , , , ax, ay, az]) => sum + 4 * (Math.hypot(ax, ay, az) + reach) * reach, 0);
  assert.ok(many.length > 50 && covered <= 2 * (150 + 9.7) * 120 * 0.45 + 80 + 1, `${many.length} cover ${covered}`);
  // A low garden with a line of light on each side and a bulb in each corner: more than it may cover, so they are narrower, but all there.
  const sides = [[0, 28, 56, 0.1], [0, -28, 56, 0.1], [28, 0, 0.1, 56], [-28, 0, 0.1, 56]], corners = [[20, 20], [20, -20], [-20, 20], [-20, -20]];
  const garden = glows([...sides.map(([x, z, w, d]) => box(x, 2.9, z, w, 0.1, d, EMISSIVE)), ...corners.map(([x, z]) => box(x, 1, z, 0.3, 0.3, 0.3, EMISSIVE))]);
  assert.equal(garden.length, 8);
  assert.ok(new Set(garden.slice(0, 4).map(([, , , reach]) => reach.toFixed(4))).size === 1, 'the same on every side');
});

test('the sky is a disc, with the moon where its light comes from and the horizon at the rim', () => {
  const { data, width, height } = bakeHeaven();
  assert.equal(width, height);
  assert.equal(data.length, width * height * 4);
  const at = ([x, y, z]) => {
    const [u, v] = [x, z].map((n) => Math.floor((n / (1 + y) * SKY_DISC / 2 + 0.5) * width));
    return data.subarray((v * width + u) * 4, (v * width + u) * 4 + 4);
  };
  const [r, g, b, stars] = at(MOON);
  assert.ok(r > 150 && g > 150 && b > 150 && stars === 0, `${[r, g, b, stars]}`);
  for (let turn = 0; turn < 6.28; turn += 0.1) {
    const [low] = [at([Math.cos(turn) * 0.99995, 0.01, Math.sin(turn) * 0.99995])];
    HORIZON.forEach((n, c) => assert.ok(Math.abs(low[c] - n * 255) < 14, `${low} at ${turn}`));
  }
});

// The system, with workers that answer when they are told to.
function page({ cores = 4, safemode = false } = {}) {
  const workers = [];
  globalThis.Worker = class {
    said = [];
    constructor() { workers.push(this); }
    postMessage(message) { this.said.push(message); }
    terminate() { this.gone = true; }
  };
  Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: cores }, configurable: true });
  const written = [], picked = [], hazes = [];
  const haze = { become: (bytes) => hazes.push(bytes), update() {} };
  const position = new T.Vector3(1, 2, 1);
  const world = {
    graphics: { view: { position }, renderer: { backend: {}, copyTextureToTexture: (_from, to, _region, at) => { if (to.isData3DTexture) written.push(at.clone()); } } },
    interiors: { drawn: false },
    stage: { light: new StreetLight(), haze, glows: { pick: (_eye, near) => picked.push([...near].length), update() {} } },
  };
  const light = new ClientLight(world);
  light.init({ safemode });
  light.start();
  const baked = () => workers.flatMap(({ said }) => said.splice(0).filter((m) => m.say === 'bake'));
  const answer = (worker, { ring, tx, tz }) => worker.onmessage({ data: { say: 'tile', ring, tx, tz, bytes: new Uint8Array(TILE * TILE * RINGS[ring].layers * 4) } });
  /** Goes on until nobody is asked for anything, and gives what was asked for. */
  const settle = () => {
    const all = [];
    for (let quiet = 0; quiet < 40;) {
      light.update(0.1);
      quiet++;
      for (const worker of workers) for (const m of worker.said.splice(0)) if (m.say === 'bake') { all.push(m); answer(worker, m); quiet = 0; }
    }
    return all;
  };
  return { world, light, workers, position, written, picked, hazes, baked, answer, settle };
}
const building = (x, z, shapes = [box(0, 2, 0, 4, 4, 4)]) => ({ id: `${x},${z}`, level: 1, site: { min: { x: x - 4, z: z - 4 }, size: { x: 8, z: 8 } }, drawing: () => shapes });

test('every tile around the camera is baked once, the near ones first, and then nobody is asked for anything', () => {
  const { light, world, settle, written, position, workers } = page();
  assert.equal(workers.length, 1);
  const { tiles, reach } = world.stage.light;
  light.update(0.1);
  assert.equal(reach.value.x, 0, 'nothing can be read before it is there');
  const first = settle();
  assert.equal(first.length, 3 * tiles * tiles);
  assert.equal(new Set(first.map(({ ring, tx, tz }) => `${ring} ${tx} ${tz}`)).size, first.length);
  assert.ok(first.slice(0, 8).every(({ tx, tz }) => Math.abs(tx + 0.5) < 2 && Math.abs(tz + 0.5) < 2));
  assert.equal(written.length, first.length);
  assert.ok(written.every(({ z }) => z < LAYERS));
  assert.ok(reach.value.x > 20 && reach.value.y > 80 && reach.value.z > 400);
  // On by one tile of the finest box: one row of it is new.
  position.x += TILE * RINGS[0].cell;
  const next = settle();
  assert.equal(next.length, tiles);
  assert.ok(next.every(({ ring }) => ring === 0));
});

test('where a building comes, changes or goes, the light around it is baked anew, and nowhere else', () => {
  const { light, settle, workers } = page();
  settle();
  const shapes = [box(0, 2, 0, 4, 4, 4)], one = building(0, 0, shapes);
  light.touch(one);
  const said = workers[0].said;
  light.update(0.1);
  assert.deepEqual(said.filter(({ say }) => say !== 'haze'), [], 'the street may go on changing');
  const near = settle();
  assert.ok(near.length > 40 && near.length < 192, `${near.length}`);
  // The same drawings again, and then its whole one is let go of as the visitor walks off.
  light.touch(one);
  assert.equal(settle().length, 0);
  one.drawing = (level) => (level === 2 ? undefined : shapes);
  light.touch(one);
  settle();
  light.touch(one);
  assert.equal(settle().length, 0);
  one.site = null;
  light.touch(one);
  assert.equal(settle().length, near.length);
  light.touch(building(5000, 5000));
  assert.equal(settle().length, 0, 'far from the camera');
});

test('a building that goes on changing holds up nobody, and is told of less and less often', () => {
  for (const every of [2, 25]) {
    const { light, workers, answer } = page();
    const house = building(0, 0), busy = building(40, 0);
    let height = 0;
    busy.drawing = () => shapes;
    let shapes;
    const told = { [house.id]: [], [busy.id]: [] }, anew = [];
    for (let tick = 0; tick < 60 * 60 * 5; tick++) {
      if (tick % every === 0) { shapes = [box(0, 2, 0, 4, 1 + (height = (height + 1) % 7), 4)]; light.touch(busy); }
      if (tick === 600) light.touch(house);
      light.update(1 / 60);
      for (const worker of workers) for (const m of worker.said.splice(0)) {
        if (m.say === 'building') told[m.id].push(tick / 60);
        if (m.say === 'bake') { answer(worker, m); if (tick > 7200) anew.push(m); }
      }
    }
    assert.ok(told[house.id].length === 1 && told[house.id][0] < 10.5, `told at ${told[house.id]}`);
    const times = told[busy.id], gaps = times.slice(1).map((n, i) => n - times[i]);
    assert.ok(times[0] < 1.1 && times.length < 14, `told ${times.length} times in 5 minutes`);
    assert.ok(gaps.every((gap, i) => i === 0 || gap > gaps[i - 1] * 1.3 || gap >= 60), gaps.map((n) => n.toFixed(1)).join());
    assert.ok(anew.length > 0, 'what stands is baked anew in between');
    assert.ok(light.settled === false);
  }
  // Somebody who works on a block and saves it now and then sees it at once.
  const { light, workers } = page(), one = building(0, 0);
  for (let i = 0; i < 5; i++) {
    one.drawing = ((shapes) => () => shapes)([box(0, 2, 0, 4, 1 + i, 4)]);
    light.touch(one);
    for (let t = 0; t < 100; t++) {
      light.update(0.1);
      if (t === 4) assert.equal(workers[0].said.filter(({ say }) => say === 'building').length, 1, `save ${i}`);
    }
    workers[0].said.length = 0;
  }
});

test('what is told of a building that is as it was before is nothing, whoever says that it has changed', () => {
  const { light, settle, workers } = page();
  const shapes = [box(0, 2, 0, 4, 4, 4)], one = building(0, 0, shapes);
  light.touch(one);
  settle();
  // Its claim is told anew, and then it goes and another comes that is drawn alike.
  light.touch(one);
  assert.equal(settle().length, 0);
  light.touch({ ...one, site: null });
  light.touch(building(0, 0, [box(0, 2, 0, 4, 4, 4)]));
  assert.equal(settle().length, 0);
  assert.ok(workers.length);
});

test('a preview that the block itself takes the place of, under another name, bakes nothing anew', () => {
  const { light, settle, workers } = page();
  const shapes = () => [box(0, 2, 0, 4, 4, 4), box(0, 5, 0, 1, 1, 1, EMISSIVE)], preview = building(0, 0, shapes());
  light.touch(preview);
  settle();
  const handOver = (from, to) => {
    from.site = null;
    light.touch(from);
    light.touch(to);
    const said = [];
    for (let i = 0; i < 9; i++) { light.update(0.1); said.push(...workers[0].said.filter(({ say }) => say === 'building')); }
    return { said, anew: settle().length };
  };
  const block = { ...building(0, 0, shapes()), id: 'block' };
  const { said, anew } = handOver(preview, block);
  assert.deepEqual([...new Set(said.map(({ id, solids }) => `${id} ${solids ? 'comes' : 'goes'}`))], ['0,0 goes', 'block comes']);
  assert.equal(anew, 0);
  assert.ok(handOver(block, { ...building(0, 0), id: 'other' }).anew > 40, 'one that looks different');
});

test('what has gone leaves the light at once, however often it had changed before', () => {
  const { light, workers, answer } = page(), busy = building(0, 0);
  const said = [];
  const tick = () => {
    light.update(0.1);
    for (const worker of workers) for (const m of worker.said.splice(0)) { if (m.say === 'bake') answer(worker, m); if (m.say === 'building') said.push(!!m.solids); }
  };
  for (let i = 0; i < 1500; i++) {
    if (i % 10 === 0) { const shapes = [box(0, 2, 0, 4, 1 + (i / 10 % 7), 4)]; busy.drawing = () => shapes; light.touch(busy); }
    tick();
  }
  const { site } = busy;
  said.length = 0;
  busy.site = null;
  light.touch(busy);
  for (let i = 0; i < 6; i++) tick();
  assert.deepEqual(said, [false]);
  // It is back right away, and has to wait as it would have.
  busy.site = site;
  light.touch(busy);
  for (let i = 0; i < 40; i++) tick();
  assert.deepEqual(said, [false]);
  for (let i = 0; i < 600; i++) tick();
  assert.deepEqual(said, [false, true]);
});

test('one that shines is told as far as its light goes', () => {
  const anew = (finish) => {
    const { light, settle } = page();
    settle();
    light.touch(building(0, 0, [box(0, 4, 0, 6, 6, 1, finish)]));
    return settle().filter(({ ring }) => ring === 1).length;
  };
  assert.ok(anew(EMISSIVE) > anew(MATTE));
});

test('one who sways where the tiles move on has them baked once', () => {
  const { position, settle } = page();
  const side = TILE * RINGS[0].cell;
  position.set(side * 0.5 - 0.1, 2, 1);
  settle();
  let more = 0;
  for (let i = 0; i < 20; i++) { position.x = side * 0.5 + (i % 2 ? -0.15 : 0.15); more += settle().length; }
  assert.equal(more, 0);
});

test('a building with nothing in its finer preview stands in the light with what it has', () => {
  const { light, settle, workers } = page();
  settle();
  const few = [box(0, 2, 0, 4, 4, 4)], one = building(0, 0);
  one.drawing = (level) => [few, [], undefined][level];
  light.touch(one);
  const told = [];
  for (let i = 0; i < 9; i++) { light.update(0.1); told.push(...workers[0].said.filter(({ say }) => say === 'building')); workers[0].said.length = 0; }
  assert.equal(told.length, 1);
  assert.deepEqual(readSolids(told[0].solids), few);
});

test('coming back to a building that is as it was bakes nothing anew', () => {
  const { light, settle, workers } = page();
  const few = [box(0, 2, 0, 4, 4, 4)], one = building(0, 0);
  const near = () => { const all = [box(0, 2, 0, 4, 4, 4), box(0, 5, 0, 1, 1, 1, EMISSIVE)]; one.drawing = (level) => [few, few, all][level]; one.level = 2; light.touch(one); };
  const far = () => { one.drawing = (level) => [few, few, undefined][level]; one.level = 1; light.touch(one); };
  far();
  settle();
  near();
  assert.ok(settle().length > 40);
  for (let i = 0; i < 2; i++) {
    far();
    assert.equal(settle().length, 0);
    near();
    assert.equal(settle().length, 0);
  }
  one.drawing = () => [box(0, 2, 0, 4, 5, 4)];
  light.touch(one);
  assert.ok(settle().length > 40, 'and what has changed is told');
  assert.ok(workers.length);
});

test('the light of lamps is where they stand: at the start, after a leap, and when the avenues change', () => {
  const { light, position, settle } = page();
  // The first tiles are asked for before anybody has said where the lamps are.
  light.update(0.1);
  light.posts(lampsAround(position.x, position.z, [], 960));
  settle();
  const { tiles } = light.world.stage.light;
  // On by foot: the lamps that come and go are out of reach of every tile there is.
  position.x += 33;
  settle();
  light.posts(lampsAround(position.x, position.z, [], 960));
  assert.equal(settle().length, 0);
  position.x += 5000;
  light.update(0.1);
  assert.equal(settle().length, 0, 'outside the city nobody knows where there are avenues until the country has come');
  land.become(raiseCountry());
  light.posts(lampsAround(position.x, position.z, [], 960));
  assert.ok(settle().length >= 3 * tiles * tiles);
  // One lamp is gone.
  const places = lampsAround(position.x, position.z, [], 960), at = places.findIndex((x, i) => i % 2 === 0 && Math.hypot(x - position.x, places[i + 1] - position.z) < 200);
  light.posts(places.toSpliced(at, 2));
  const anew = settle();
  assert.ok(anew.length > 0 && anew.length < 100, `${anew.length}`);
  assert.ok(anew.every(({ ring, tx, tz }) => {
    const side = RINGS[ring].cell * TILE;
    return Math.max(tx * side - places[at], places[at] - (tx + 1) * side, tz * side - places[at + 1], places[at + 1] - (tz + 1) * side) < 70;
  }));
});

test('the lamps can be drawn before anybody knows where they stand, and where there is none', () => {
  const { mesh: { geometry }, follow } = createLamps(), drawn = () => [geometry.instanceCount, geometry.attributes.place.count >= geometry.instanceCount, Math.abs(geometry.attributes.place.getX(0)) > 1e6];
  assert.deepEqual(drawn(), [1, true, true]);
  assert.equal(follow(-3300, -600, []), true);
  assert.deepEqual(drawn(), [1, true, true], 'on the mountains');
  follow(0, 40, []);
  assert.ok(drawn()[0] > 20 && drawn()[1] && !drawn()[2]);
});

test('the haze is worked out for where the eye is, and again when it has gone some way or something shines anew', () => {
  const { light, workers, hazes, position } = page();
  const asked = () => { for (let i = 0; i < 8; i++) light.update(0.1); return workers[0].said.splice(0).filter(({ say }) => say === 'haze'); };
  const answer = () => workers[0].onmessage({ data: { say: 'haze', bytes: new Uint8Array(HAZE_SIDE * HAZE_SIDE * 4) } });
  assert.deepEqual(asked(), [{ say: 'haze', x: 1, y: 2, z: 1 }]);
  position.x = 50;
  assert.deepEqual(asked(), [], 'one at a time');
  answer();
  assert.deepEqual(asked(), [{ say: 'haze', x: 50, y: 2, z: 1 }]);
  answer();
  position.x = 54;
  assert.deepEqual(asked(), []);
  light.touch(building(100, 0));
  assert.equal(asked().length, 1);
  assert.equal(hazes.length, 2);
});

test('haze glows towards a light in its colour, low down, and not at all where there is none', () => {
  const baker = new LightBaker();
  const at = (bytes, x, y, z) => {
    const [u, v] = [x, z].map((n) => Math.floor((n / (1 + y) * SKY_DISC / 2 + 0.5) * HAZE_SIDE));
    return bytes.subarray((v * HAZE_SIDE + u) * 4, (v * HAZE_SIDE + u) * 4 + 3);
  };
  assert.ok(baker.haze(0, 2, 0).every((n, i) => n === (i % 4 === 3 ? 255 : 0)));
  baker.set('sign', [box(0, 12, 0, 20, 12, 60, EMISSIVE, 0x20ff80)], 200, 0);
  const bytes = baker.haze(0, 2, 0), towards = at(bytes, 0.999, 0.03, 0);
  assert.ok(towards[1] > 8 && towards[1] > 2 * towards[0], `${towards}`);
  assert.ok(at(bytes, -0.99, 0.03, 0)[1] < towards[1] / 5, 'not behind the back');
  assert.ok(at(bytes, 0.5, 0.86, 0)[1] < towards[1] / 5, 'nor overhead');
  baker.set('sign', null);
  baker.set('sign', [box(0, 12, 0, 20, 12, 1, EMISSIVE, 0x20ff80)], 9, 0);
  assert.ok(at(baker.haze(0, 2, 0), 0.999, 0.03, 0)[1] < 3, 'what is close by has a halo instead');
});

test('light goes by a post, whose shadow would be a smudge beside it, and not through a floor of boards', () => {
  const meets = (shapes, ox, oy, oz, dx, dy, dz) => new Building(shapes, 0, 0).cast(ox, oy, oz, dx, dy, dz, { distance: 60, solid: -1, building: null, nx: 0, ny: 0, nz: 0 });
  const post = box(0, 4, 0, 0.3, 8, 0.3), wall = box(0, 4, -0.7, 9, 8, 1);
  assert.equal(meets([post], 0, 4, 9, 0, 0, -1), false);
  assert.equal(meets([box(0, 4, 0, 0.3, 8, 3)], 9, 4, 0, -1, 0, 0), true, 'a wall as thin as a post keeps light off');
  assert.equal(meets([box(0, 4, 0, 0.8, 8, 0.8)], 0, 4, 9, 0, 0, -1), true, 'so does a pillar');
  const boards = Array.from({ length: 41 }, (_, k) => box(0, 3, (k - 20) * 0.31, 12, 0.08, 0.3));
  assert.equal(meets(boards, 1, 9, 0.05, 0, -1, 0), true, 'and a floor of boards');
  // A place at a post on a wall is led out of the wall, and one at a post that stands alone out of the post.
  const out = new Float64Array(3), building = new Building([post, wall], 0, 0);
  assert.ok(Math.abs(building.distance(0, 4, 0.2, 2, out) - 0.4) < 1e-6 && out[2] > 0.99);
  assert.ok(Math.abs(new Building([post], 0, 0).distance(0, 4, 0.2, 2, out) - 0.05) < 1e-6 && out[2] > 0.99);
});

test('the haze that the street and the loading screen begin with is that of the lamps', () => {
  const first = new Haze().texture.image.data;
  for (const [x, z] of [[64, 6], [0, 60], [128, 128]]) {
    const baker = new LightBaker();
    baker.posts(lampsAround(x, z, [], 520));
    const bytes = baker.haze(x, 1.7, z);
    for (const up of [0.04, 0.1, 0.2, 0.5]) {
      const mean = [0, 0, 0], begun = [0, 0, 0], out = Math.sqrt(1 - up * up);
      for (let turn = 0; turn < 24; turn++) {
        const [u, v] = [Math.cos(turn / 24 * 2 * Math.PI), Math.sin(turn / 24 * 2 * Math.PI)].map((n) => Math.floor((n * out / (1 + up) * SKY_DISC / 2 + 0.5) * HAZE_SIDE));
        for (let c = 0; c < 3; c++) { mean[c] += bytes[(v * HAZE_SIDE + u) * 4 + c] * HAZE_FULL / 24; begun[c] += first[(v * HAZE_SIDE + u) * 4 + c] * HAZE_FULL / 24; }
      }
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(mean[c] - begun[c]) < 4, `${mean} and ${begun} at ${up}`);
        assert.ok(Math.abs(begun[c] - LAMP_HAZE[c] * 255 * Math.exp(-LAMP_HAZE_THIN * up)) < 3, `${begun} at ${up}`);
      }
    }
  }
});

test('a tile that the camera has left behind is dropped when it comes, and asked for again where it stands', () => {
  const { light, position, workers, baked, answer, written } = page();
  light.update(0.1);
  const [{ ring, tx, tz }] = baked();
  position.x += 100000;
  light.update(0.1);
  answer(workers[0], { ring, tx, tz });
  light.update(0.1);
  assert.equal(written.length, 0);
  light.update(0.1);
  assert.ok(baked().every((m) => m.tx > 100));
});

test('of two answers for a tile that was left and came back, the one asked for last counts', () => {
  const { light, position, workers, answer, written } = page({ cores: 12 });
  light.update(0.1);
  const first = workers[0].said.splice(0).find(({ say }) => say === 'bake');
  position.x += 100000;
  light.update(0.1);
  position.x -= 100000;
  let again;
  for (let i = 0; i < 40 && !again; i++) {
    light.update(0.1);
    for (const worker of workers.slice(1)) for (const m of worker.said.splice(0)) if (m.say === 'bake') {
      if (m.ring === first.ring && m.tx === first.tx && m.tz === first.tz) again = worker;
      else answer(worker, m);
    }
  }
  assert.ok(again);
  const before = written.length;
  answer(workers[0], first);
  light.update(0.1);
  light.update(0.1);
  const slots = written.slice(before).length;
  answer(again, first);
  for (let i = 0; i < 4; i++) light.update(0.1);
  assert.equal(written.length, before + slots + 1, 'only the later one is written');
});

test('of two answers of the same worker for one tile the later one counts, though both have come before either is taken', () => {
  const { light, position, workers, written, world } = page();
  light.update(0.1);
  const [first] = workers[0].said.splice(0).filter(({ say }) => say === 'bake');
  const filled = (n) => ({ data: { say: 'tile', ...first, say: 'tile', bytes: new Uint8Array(TILE * TILE * RINGS[first.ring].layers * 4).fill(n) } });
  const wrote = [], { write } = world.stage.light;
  world.stage.light.write = function (renderer, ring, tx, tz, bytes) { if (ring === first.ring && tx === first.tx && tz === first.tz) wrote.push(bytes[0]); return write.call(this, renderer, ring, tx, tz, bytes); };
  // It goes and comes back before the answer has been taken, and the same worker is asked again.
  position.x += 100000;
  light.update(0.1);
  workers[0].said.length = 0;
  position.x -= 100000;
  workers[0].onmessage(filled(1));
  for (let i = 0; i < 400 && !wrote.length; i++) {
    light.update(0.1);
    for (const m of workers[0].said.splice(0)) if (m.say === 'bake') workers[0].onmessage(m.ring === first.ring && m.tx === first.tx && m.tz === first.tz ? filled(2) : { data: { say: 'tile', ring: m.ring, tx: m.tx, tz: m.tz, bytes: new Uint8Array(TILE * TILE * RINGS[m.ring].layers * 4) } });
  }
  assert.deepEqual(wrote, [2]);
  assert.ok(written.length);
});

test('halos are picked from the drawing that is seen, once a worker has said what glows on it', () => {
  const { light, workers, picked, settle, position } = page();
  const shapes = [box(0, 2, 0, 4, 4, 4, EMISSIVE)];
  light.touch(building(0, 0, shapes));
  const asked = [];
  for (let i = 0; i < 10; i++) { light.update(0.1); asked.push(...workers[0].said.filter(({ say }) => say === 'shine')); workers[0].said.length = 0; }
  assert.equal(asked.length, 1);
  assert.deepEqual(readSolids(asked[0].solids), shapes);
  assert.equal(picked.at(-1), 0);
  workers[0].onmessage({ data: { say: 'glows', id: asked[0].id, glows: new Float32Array(GLOW) } });
  settle();
  assert.equal(picked.at(-1), 1);
  const times = picked.length;
  settle();
  assert.equal(picked.length, times, 'nothing has changed');
  position.x += 5;
  settle();
  assert.equal(picked.length, times + 1);
  position.x += 1000;
  settle();
  assert.equal(picked.at(-1), 0);
});

test('where the halos would cover too much, those of the building that covers the most give way', () => {
  const covers = [[0.1, 0.05], [0.2, 0], [3, 9]], room = 1.2;
  const sizes = shares(covers, room);
  assert.deepEqual(sizes.slice(0, 2), [1, 1]);
  assert.ok(sizes[2] < 0.2);
  const all = covers.reduce((sum, [round, long], i) => sum + round * sizes[i] ** 2 + long * sizes[i], 0);
  assert.ok(Math.abs(all - room) < 1e-9, `${all}`);
  assert.deepEqual(shares(covers, 20), [1, 1, 1]);
  assert.deepEqual(shares([[0, 0]], room), [1]);
  const even = shares([[2, 0], [2, 0]], 1);
  assert.ok(even.every((size) => Math.abs(size - 0.5) < 1e-9));
});

test('without a worker the street stands in the open and nothing else is the matter', () => {
  const { light, workers, world, written } = page();
  workers[0].onerror();
  light.touch(building(0, 0));
  light.posts([1, 2]);
  assert.ok(light.settled);
  for (let i = 0; i < 9; i++) light.update(0.1);
  assert.equal(world.stage.light.reach.value.x, 0);
  assert.equal(written.length, 0);
  assert.ok(LAMP_HEIGHT < 5, 'within the lamp as it is drawn');
});

test('in safe mode there is no worker', () => {
  const { light, workers } = page({ safemode: true });
  for (let i = 0; i < 9; i++) light.update(0.1);
  assert.equal(workers.length, 0);
});

test('a tile goes to its place in the boxes, and its lowest layer to the flat texture that the ground reads', () => {
  const street = new StreetLight(), { layers, from } = RINGS[1], side = street.tiles * TILE;
  const bytes = new Uint8Array(TILE * TILE * layers * 4).map((_, i) => i % 251), lowest = bytes.slice(0, TILE * TILE * 4);
  const expected = [
    { to: 'boxes', at: [side - TILE, 2 * TILE, from], size: [TILE, TILE, layers], bytes },
    { to: 'floor', at: [side - TILE, 2 * TILE, 1], size: [TILE, TILE, 1], bytes: lowest },
  ];
  const named = (texture) => texture === street.texture ? 'boxes' : texture === street.floor ? 'floor' : 'another';
  const write = (renderer, put) => {
    street.write(renderer, 1, -1, 2, bytes);
    assert.deepEqual(put, expected);
  };

  const copied = [];
  write({
    backend: {},
    copyTextureToTexture: (carrier, to, { min, max }, at) => copied.push({ to: named(to), at: at.toArray(), size: max.clone().sub(min).toArray(), bytes: carrier.image.data.slice() }),
  }, copied);

  const written = [], there = new Set();
  const writeTexture = ({ texture, origin }, from, { bytesPerRow, rowsPerImage }, size) => {
    assert.deepEqual([bytesPerRow, rowsPerImage], [TILE * 4, TILE]);
    written.push({ to: named(texture), at: origin, size, bytes: from.slice(0, size[0] * size[1] * size[2] * 4) });
  };
  write({
    backend: { device: { queue: { writeTexture } }, get: (texture) => ({ texture: there.has(texture) ? texture : undefined }) },
    initTexture: (texture) => there.add(texture),
  }, written);
});
