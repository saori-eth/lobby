// Mounts that are told as a recipe: what one may say, what it can cost whoever meets it, and what is drawn from it.
// Run with node --test packages/engine/tests/mount-recipe.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { compileMount, unpackMount } = await import('../extras/avatar/MountDesign.ts');
const { RECIPE, RECIPE_BYTES, LIMITS, compileRecipe, unpackRecipe } = await import('../extras/avatar/MountRecipe.ts');
const { Build, MESH_TRIANGLES } = await import('../extras/avatar/MountBuild.ts');
const { canvas } = await import('../extras/avatar/MountCanvas.ts');
const { HEAD, KIND, ROW, ROWS, SPACE, WIDE } = await import('../extras/paint/Canvas.ts');
const { PAINTED, kindOf } = await import('../extras/avatar/MountFinish.ts');
const { GLOW } = await import('../extras/avatar/AvatarWriter.ts');
const { motorbike } = await import('../extras/avatar/MountKit.ts');
const { stock } = await import('../extras/avatar/MountStock.ts');
const { Mount } = await import('../extras/avatar/Mount.ts');

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i)), color = '#d5273a';
const box = { name: 'a', color, box: [0, 500, 0, 800, 800, 800] };
/** Everything there is to say, at least once. */
const all = {
  joints: { front: [0, 900, -600], arm: [100, 200, 300] }, wheels: { fore: ['front', 0, 300, -700, 300, 120], aft: ['body', 0, 300, 700, 300, 160] },
  parts: [
    { name: 'skin', color, loft: [[0, 700, -500, 200, 200], [0, 800, 0, 400], [0, 700, 500, 100, 60]], section: 'square', cap: 'round', straight: true },
    { name: 'skin', color: '#101010', finish: 'leather', mirror: true, tube: [[200, 300, 0, 40], [260, 500, 100, 60, 30], [200, 700, 300, 40]], section: [[-100, -100], [100, -80], [0, 100]] },
    { color: '#c0c4c8', finish: 'chrome', joint: 'front', tube: [[0, 300, -700, 20], [0, 900, -600, 30]], open: true },
    { name: 'tyre', color: '#101010', finish: 'rubber', joint: 'fore', at: [0, 300, -700], axis: [1, 0, 0], turned: [[200, -50], [300, 0], [200, 50]] },
    { name: 'spoke', color: '#c0c4c8', joint: 'aft', at: [0, 300, 700], axis: [1, 0, 0], turned: [[40, 0], [260, 10], [260, 30]], repeat: 5 },
    { color, plate: [[-100, 200], [100, 200], [100, 400], [-100, 500]], from: 'front', between: [-300, -280], bevel: 5 },
    { color: '#ffffff', finish: 'glow', joint: 'arm', box: [100, 200, 300, 80, 60, 40] }, { color: '#123456', finish: 'glass', ball: [0, 950, 0, 200, 100, 300] },
  ],
  paint: [
    { on: 'skin', from: 'around', color: '#ffffff', finish: 'satin', fade: ['#ff8800', 90], strength: 80, patchy: 40 },
    { on: ['skin', 'tyre'], from: 'side', line: [[-400, 700], [0, 800], [400, 700]], width: 20, smooth: true, raise: -4, soft: 3, fade: ['none', 0], between: [0, 200] },
    { from: 'top', area: [[-50, -400], [50, -400], [0, 200]], color: '#ffffff', width: 8, round: true, mirror: true }, { from: 'front', ring: [0, 700, 60], marks: [8, 8], times: 6, round: true, raise: 4 },
    { on: 'spoke', from: 'right', disc: [700, 300, 90], finish: 'metal', ribs: [20, 8, 45], raise: 3 }, { from: 'left', line: [[-300, 600], [300, 600]], marks: [10, 4], every: 30, color: '#000000' },
    { from: 'back', text: ['No. 7', -100, 700, 80, 10], color: '#ffff00', finish: 'glow' }, { from: 'bottom', color: '#202020' }, { on: 'spoke', color: '#303030', fade: ['none', 90] },
  ],
  wear: 50, dust: 0, moves: [['front', 'yaw', 'turn', 20], ['body', 'lift', 'time', 31]], lamps: [['front', 0, 800, -760, '#ffffff', 80]],
  rider: { seat: [0, 860, 240], hands: ['front', 300, 1000, -400], feet: ['body', 190, 430, 300], joints: { head: [10, 0, -5] } },
};

test('a recipe comes out of its bytes as it went in, and the motorbike fits', () => {
  for (const source of [all, motorbike.look]) {
    const { recipe, bytes } = compileRecipe(source), again = compileRecipe(unpackRecipe(Uint8Array.from(bytes)));
    console.log(bytes.length, 'of', RECIPE_BYTES, 'bytes');
    assert.equal(bytes[0], RECIPE);
    assert.deepEqual(again.bytes, bytes);
    assert.deepEqual(again.recipe, recipe);
    const code = btoa(String.fromCharCode(...bytes)), [mine, theirs] = [compileMount(source), unpackMount(code)];
    assert.deepEqual([mine.code, theirs.code], [code, code]);
    for (const key of ['moves', 'joints', 'wheels', 'lamps', 'seat', 'hands', 'feet', 'held']) assert.deepEqual(theirs[key], mine[key], key);
    assert.equal(theirs.model, mine.model, 'whoever rides the same one shares it');
  }
});

test('its mesh has the corners of an avatar, stays within its triangles and faces out', () => {
  for (const design of [stock('motorbike'), compileMount(all)]) {
    const { attributes, index } = design.geometry, { position, normal, dye, surface, skinIndex } = attributes;
    console.log(index.count / 3, 'triangles', position.count, 'corners');
    assert.deepEqual(Object.keys(attributes).sort(), ['dye', 'normal', 'position', 'skinIndex', 'skinWeight', 'surface']);
    assert.ok(index.count / 3 <= MESH_TRIANGLES);
    for (const { array } of Object.values(attributes)) assert.ok(array.every(Number.isFinite));
    assert.ok(skinIndex.array.every((joint) => joint < design.joints.length + design.wheels.length));
    // Until it is painted it is in the colours and the finishes of its parts.
    assert.ok(surface.array.every((kind, i) => i % 2 || kind === GLOW || (kind >= kindOf('paint') && kind <= kindOf('glass'))));
    const [a, b, c, n] = many(4, () => new THREE.Vector3());
    let wrong = 0;
    for (let at = 0; at < index.count; at += 3) {
      const [p, q, r] = [0, 1, 2].map((k) => index.getX(at + k));
      n.fromBufferAttribute(normal, p).add(b.fromBufferAttribute(normal, q)).add(c.fromBufferAttribute(normal, r));
      a.fromBufferAttribute(position, p);
      if (b.fromBufferAttribute(position, q).sub(a).cross(c.fromBufferAttribute(position, r).sub(a)).dot(n) < 0) wrong++;
    }
    assert.ok(wrong <= index.count / 300, `${wrong} triangles look in`);
    // Once it is, every corner says where on the pictures it is, and both can be had again.
    const plain = dye.array.slice();
    design.model.wear({ pair: 3, x: 0.5, y: 0, size: 0.5 });
    assert.ok(many(dye.count, (i) => i).every((i) => surface.getX(i) === PAINTED && dye.getZ(i) === 3 && dye.getX(i) >= 0.5 && dye.getX(i) <= 1 && dye.getY(i) >= 0 && dye.getY(i) <= 0.5));
    design.model.wear();
    assert.deepEqual(dye.array, plain);
  }
});

test('however plain a net is, its corners stay on their own piece of the picture', () => {
  // So many that each has a few rows for a profile of many edges.
  const crowd = { parts: many(70, (i) => ({ color, at: [(i % 10) * 200 - 1000, 100, Math.floor(i / 10) * 200 - 600], axis: [0, 1, 0], turned: [[0, 0], [60, 0], [60, 30], [30, 30], [30, 60], [70, 60], [70, 130], [0, 130]] })) };
  for (const source of [crowd, all, motorbike.look]) {
    const { charts, mesh: { chart, spot } } = new Build(compileRecipe(source).recipe);
    for (const [i, one] of chart.entries()) {
      const { wide, high } = charts[one], [x, y] = [spot[i * 2], spot[i * 2 + 1]];
      assert.ok(x > -0.1 && x < wide + 0.1 && y > -0.1 && y < high + 0.1, `${x} ${y} of ${wide} ${high}`);
    }
  }
});

test('what anybody can see of a part is there, whatever runs into it or lies close over it, and what nobody can is not', () => {
  // The end of a beam that a block runs into, all but a strip of it; a slab with a tray 40 mm over it; and a pin inside of the beam. They are far apart, as on a mount with wings.
  const at = { beam: [0, 500, 0, 200, 200, 900], block: [-40, 500, 480, 200, 260, 120], slab: [1900, 300, 0, 300, 100, 400], tray: [1900, 410, 0, 200, 40, 300], wing: [-1900, 300, 0, 300, 20, 400], pin: [0, 500, 100, 40, 40, 400] };
  const build = new Build(compileRecipe({ parts: Object.entries(at).map(([name, box]) => ({ name, color, box })) }).recipe), { place, part, index } = build.mesh, names = Object.keys(at);
  const inside = ([x, y, z], [bx, by, bz, w, h, l], more = 0) => Math.abs(x - bx) < w / 2 + more && Math.abs(y - by) < h / 2 + more && Math.abs(z - bz) < l / 2 + more;
  const corners = many(index.length / 3, (t) => ({ of: names[part[index[t * 3]]], three: [0, 1, 2].map((k) => { const i = index[t * 3 + k] * 3; return new THREE.Vector3(place[i], place[i + 1], place[i + 2]); }) })), near = new THREE.Vector3(), from = new THREE.Vector3();
  const covered = (name, spot) => corners.some(({ of, three }) => of === name && new THREE.Triangle(...three).closestPointToPoint(from.fromArray(spot), near).distanceTo(from) < 0.5);
  let looked = 0;
  for (const [name, box] of Object.entries(at)) for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) for (const u of [-0.98, -0.6, 0, 0.6, 0.98]) for (const v of [-0.98, -0.6, 0, 0.6, 0.98]) {
    const spot = box.slice(0, 3).map((n, k) => n + (k === axis ? side : k === (axis + 1) % 3 ? u : v) * box[k + 3] / 2);
    if (names.some((other) => other !== name && inside(spot, at[other], 1))) continue;
    looked++;
    assert.ok(covered(name, spot), `${name} is there at ${spot}`);
  }
  assert.ok(looked > 500);
  assert.ok(!corners.some(({ of }) => of === 'pin'), 'nothing of what is inside');
  // Who takes something out that can be seen is told where.
  assert.deepEqual(build.holes(), []);
  const gone = build.seen.slice(), first = names.indexOf('slab');
  gone.set([0, 0], first * 12);
  assert.deepEqual(build.holes(gone).map((hole) => hole.part), [first]);
});

test('one that comes from a peer is ridden before it is drawn', async () => {
  const mount = new Mount(unpackMount(compileMount({ parts: [{ ...box, color: '#445566' }], wheels: {} }).code));
  mount.advance(1 / 60, 5, 0, 0, new THREE.Vector3(0, 0, -5));
  mount.place(new THREE.Vector3(), 0, 1);
  assert.ok(await mount.design.model.bring());
  mount.place(new THREE.Vector3(), 0, 1);
  assert.ok(mount.object.children[0].geometry.index.count / 3 >= 12);
  mount.dispose();
});

test('what is wrong with one is said with the part or the stroke that it is wrong with', () => {
  const part = (more) => ({ parts: [box, { name: 'b', color, ...more }] }), paint = (more) => ({ parts: [box], paint: [{ color }, more] });
  for (const [source, why] of [
    [part({}), /part 2 \(b\) has one shape/], [part({ box: [0, 0, 0, 1, 1] }), /box of part 2 \(b\) is x, y, z, width/], [part({ box: [0, 0, 0, 1, 1, 1], ball: [0, 0, 0, 1, 1, 1] }), /one shape/],
    [part({ box: [0, 0, 0, 0, 9, 9] }), /from 1 to/], [part({ box: [0, 0, 0, NaN, 9, 9] }), /number/], [part({ box: [0, 0, 0, '9', 9, 9] }), /number/], [part({ box: [0, 0, 0, 9, 9, 9], wide: 3 }), /no field wide/], [part({ box: [0, 0, 0, 9, 9, 9], joint: 'arm' }), /joint of part 2/],
    [part({ box: [0, 0, 0, 9, 9, 9], color: 'red' }), /colour like/], [part({ box: [0, 0, 0, 9, 9, 9], finish: 'gold' }), /finish of part 2/], [part({ loft: [[0, 0, 0, 9], [0, 90, 90, 9], [0, 0, 50, 9]] }), /use a tube/], [part({ tube: [[0, 0, 0, 9]] }), /2 to 16 entries/], [part({ section: [[0, 9, 9], [9, 0], [0, 0]], loft: [[0, 0, 0, 9], [0, 0, 90, 9]] }), /^Error: Entry 1 of the section of part 2 \(b\) has 2 numbers/],
    [part({ turned: [[-5, 0], [9, 9]], at: [0, 0, 0] }), /never beyond/], [part({ plate: [[0, 0], [9, 0], [20, 0]], between: [0, 9] }), /no area/], [part({ plate: [[0, 0], [9, 0], [20, 90]], between: [9, 9] }), /begins and where/], [part({ turned: [[9, 0], [9, 9]], at: [0, 0, 0], repeat: 15 }), /repeat of part 2 \(b\) is one of 1, 2, .*, 12\./],
    [paint({ on: 'c', color }), /paint 2: no part has the name c/], [paint({ from: 'below', color }), /from of paint 2/], [paint({}), /changes nothing/], [paint({ line: [[0, 0], [9, 9]], color }), /say its width/], [paint({ line: [[0, 0], [9, 9]], area: [], color }), /one of line/],
    [paint({ line: [[0, 0], [9, 9]], marks: [4, 4], color }), /how far apart/], [paint({ marks: [4, 4], every: 9, color }), /go along a line/], [paint({ ribs: [40], color }), /^Error: The ribs of paint 2 /], [paint({ text: ['é', 0, 0, 50], color }), /writes 1 to/], [paint({ color, colour: color }), /no field colour/],
    [{ parts: many(LIMITS.parts + 1, () => box), paint: [] }, /at most 96 parts/], [{ parts: [box], paint: many(LIMITS.paint + 1, () => ({ color })) }, /at most 160 strokes/], [{ parts: [box, ['body', color, 'box', 0, 0, 0, 9, 9, 9]] }, /Lists are of the older kind/],
    [{ parts: [box], paint: many(LIMITS.paint, (i) => ({ area: many(24, (k) => [(k * 977) % 900, (i * k * 31) % 900]), color })) }, /4096 packed bytes/], [{ parts: [], paint: [] }, /nonempty/], [{ paint: [] }, /parts is a list/],
  ]) assert.throws(() => compileMount(source), why, JSON.stringify(source).slice(0, 200));
});

test('it is said what each part and each stroke costs, and the dearest of them where there is no room', () => {
  const { spent, bytes } = compileRecipe(motorbike.look), { parts, paint } = motorbike.look;
  assert.equal(spent.length, parts.length + paint.length);
  assert.ok(spent.every(([what, cost], i) => cost > 0 && what.startsWith(i < parts.length ? `part ${i + 1}` : `paint ${i + 1 - parts.length} (`)));
  const sum = spent.reduce((sum, [, cost]) => sum + cost, 0);
  assert.ok(sum < bytes.length && sum > bytes.length * 0.9, `${sum} of ${bytes.length}`);
  const large = { parts: [box], paint: many(150, (i) => ({ on: 'a', area: many(i === 40 ? 24 : 12, (k) => [(k * k * 977 + i * 401) % 1900, (i * k * 731) % 1900]), color })) };
  assert.throws(() => compileRecipe(large), (error) => /^\d+ \/ 4096 packed bytes/.test(error.message) && error.message.includes('take paint 41 (a, area) ') && error.cause.length === 151);
});

test('what does nothing is said, and nothing else', async () => {
  const disc = { from: 'front', disc: [0, 500, 90], color: '#ffffff' }, line = { line: [[-300, 500], [300, 500]], width: 20, color: '#ffffff' }, lamp = ['body', 0, 500, -410, '#ffffff', 80];
  const notes = async (paint, more = {}) => (await compileMount({ parts: [box], paint, ...more }).model.sheet()).notes;
  assert.deepEqual(await notes([disc, { ...line, round: true }], { lamps: many(3, () => lamp) }), []);
  for (const [stroke, why] of [[{ ...line, mirror: true }, /"mirror" of paint 2/], [{ ...disc, width: 5 }, /"width" of paint 2/], [{ ...line, smooth: true }, /"smooth" of paint 2/], [{ ...disc, round: true }, /"round" of paint 2/], [{ from: 'around', line: [[0, 50], [100, 50]], width: 30, between: [0, 90], color }, /"between" of paint 2/]]) {
    const said = await notes([disc, stroke]);
    assert.ok(said.length === 1 && why.test(said[0]), said.join('\n'));
  }
  assert.match((await notes([disc], { lamps: many(4, () => lamp) })).join(), /first 3 lamps shine, and there are 4/);
  assert.match((await notes([disc], { parts: [box, { color, plate: [[-900, 0], [900, 0], [0, 900]], between: [600, 620], from: 'front', bevel: 30 }] })).join(), /"bevel" of part 2/);
  // An open sheet of which one half would be made of the other, unless it begins in the middle, as one does that is meant to have two.
  const sheet = (...section) => ({ parts: [box, { color, open: true, section, loft: [[0, 900, -400, 800, 100], [0, 900, 400, 800, 100]] }] });
  assert.match((await notes([disc], sheet([10, 100], [60, 20], [100, -60]))).join(), /^The section of part 2 lies all to the right of 0/);
  for (const section of [[[0, 100], [60, 20], [100, -60]], [[-10, 100], [60, 20], [100, -60]]]) assert.deepEqual(await notes([disc], sheet(...section)), []);
});

test('it is known of each part how far its shape is off for want of triangles', () => {
  const off = (parts) => new Build(compileRecipe({ parts, paint: [] }).recipe).off, turned = [[0, -200], [400, -200], [400, 0], [380, 10], [400, 20], [400, 200], [0, 200]];
  const alone = off([box, { color, at: [0, 900, 0], axis: [0, 1, 0], turned }]), many_ = off([box, ...many(40, (i) => ({ color, at: [(i % 8) * 300 - 1000, 900, (i >> 3) * 300 - 600], axis: [0, 1, 0], turned }))]);
  assert.ok(alone.length === 2 && alone.every((far) => far >= 0 && far < 8), alone.join());
  assert.ok(many_.length === 41 && many_[0] < 1 && many_[1] > 10, many_.join());
});

test('around an open sheet it is counted from its left edge, whatever else is painted on it', () => {
  const sheet = { name: 'a', color, open: true, section: [[-100, 0], [0, 0], [100, 0]], loft: [[0, 500, -400, 800, 100], [0, 500, 400, 800, 100]] }, line = { from: 'around', line: [[10, 0], [10, 100]], width: 20, mirror: true, color: '#ffffff' };
  // Where across it, in millimetres from the middle, the first place of each line is that comes to a tile.
  const across = (...more) => {
    const { corners, table } = canvas(new Build(compileRecipe({ parts: [sheet], paint: [line, ...more] }).recipe)), at = new Set(), rows = many(corners.length / WIDE, (i) => corners.subarray(i * WIDE, (i + 1) * WIDE));
    for (const [, , first, count] of rows) for (let i = 0; i < count; i++) { const stroke = table[first * 4 + i]; if (table[stroke * 4] === KIND.line && table[stroke * 4 + 1] === SPACE.around) at.add(table[(stroke + HEAD) * 4]); }
    const [low, high] = [rows.reduce((least, row) => (row[11] < least[11] ? row : least)), rows.reduce((most, row) => (row[11] > most[11] ? row : most))];
    return [...at].map((way) => Math.round(Math.abs(low[4] + ((way - low[11]) / (high[11] - low[11])) * (high[4] - low[4]))));
  };
  const alone = across(), beside = across({ from: 'top', disc: [300, 0, 40], color: '#101010' });
  assert.ok(alone.length && beside.length);
  for (const x of [...alone, ...beside]) assert.equal(x, 320);
});

/** What one costs, which is checked for each: it is within its limits whatever it says, and has no number that is none. */
function cost(name, source) {
  const { recipe, bytes } = compileRecipe(source), begun = performance.now(), build = new Build(recipe), sheet = canvas(build), took = performance.now() - begun;
  const triangles = build.mesh.index.length / 3, { steps, corners, index, table } = sheet, work = steps.reduce((sum, [, , work]) => sum + work, 0), lost = sheet.lost.reduce((sum, { tiles }) => sum + tiles, 0);
  if (name) console.log(name.padEnd(16), bytes.length, 'bytes', triangles, 'triangles', steps.length, 'steps', Math.round(work / 1000), 'M', lost, 'left off', Math.round(took), 'ms');
  assert.ok(triangles > 0 && triangles <= MESH_TRIANGLES, name);
  // Its steps are about as long as each other, so that a page can do as many as it has time for.
  assert.ok(steps.every(([, , work]) => work < 3000) && work < 500000 && corners.length / WIDE < 40000 && table.length <= ROW * ROWS * 4, name);
  assert.equal(steps.reduce((sum, [, count]) => sum + count, 0), index.length);
  for (const numbers of [build.mesh.place, build.mesh.normal, build.mesh.spot, corners, table]) assert.ok(numbers.every(Number.isFinite), name);
  assert.ok(took < 3000, `${name} takes ${took} ms`);
}

test('as much as fits of anything costs no more than there is room for', () => {
  let seed = 9;
  const wild = (low, high) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return low + (seed / 2 ** 32) * (high - low); };
  const zigzag = (i) => many(24, (k) => [-400 + k * 34, (k % 2 ? 800 : 200) + i]), most = 2500;
  for (const [name, source] of Object.entries({
    balls: { parts: many(96, (i) => ({ color, mirror: true, ball: [200 + (i % 8) * 280, 500, i * 20 - 900, 300, 300, 300] })) },
    repeats: { parts: many(40, (i) => ({ color, mirror: true, at: [(i % 8) * 300, 500, i * 40 - 1200], turned: [[100, 0], [150, 10], [100, 20]], repeat: 12 })) },
    tubes: { parts: many(24, () => ({ color, tube: many(16, () => [wild(-most, most), wild(-most, most), wild(-most, most), wild(1, 900)]) })) },
    plates: { parts: many(20, (i) => ({ color, plate: many(24, () => [wild(-most, most), wild(-most, most)]), between: [i * 50, i * 50 + 20], bevel: 200 })) },
    sections: { parts: many(20, (i) => ({ color, section: many(16, () => [wild(-100, 100), wild(-100, 100)]), loft: many(8, (k) => [i, 500, k * 100, wild(1, most), wild(1, most)]) })) },
    tiny: { parts: [{ color, box: [0, 0, 0, 1, 1, 1] }], paint: [{ color, raise: 100 }] }, huge: { parts: [{ color, box: [most, -most, most, most, most, most] }, { color, box: [0, 0, 0, most, 1, 1] }], paint: [{ color, raise: -100, soft: 1000 }] },
    lines: { parts: [box], paint: many(49, (i) => ({ line: zigzag(i), width: 900, smooth: true, color, raise: 5 })) }, areas: { parts: [box], paint: many(40, (i) => ({ area: zigzag(i), width: 5, smooth: true, color, raise: -9 })) },
    ribs: { parts: [box], paint: many(160, (i) => ({ ribs: [2, 1, i], color, raise: 5, patchy: 50 })) }, texts: { parts: [box], paint: many(160, (i) => ({ text: ['88888888', -400, 100 + i, 400], color })) },
    marks: { parts: [box], paint: many(140, (i) => ({ line: [[-400, 100 + i * 5], [400, 100 + i * 5], [0, 900]], marks: [4, 4], every: 1, color, raise: 5 })) },
    'around many': { parts: many(40, (i) => ({ name: 'a', color, mirror: true, tube: [[100 + i * 30, 100, 0, 40], [100 + i * 30, 900, 0, 40]] })), paint: many(100, (i) => ({ from: 'around', line: [[0, i], [100, i]], width: 9, mirror: true, color, raise: 5 })) },
  })) cost(name, { paint: [], ...source });
});

test('nothing that a peer sends throws, and what is taken of it is within the limits', () => {
  const { bytes: good } = compileRecipe(all), { bytes: bike } = compileRecipe(motorbike.look), text = (bytes) => btoa(String.fromCharCode(...bytes));
  for (const bytes of [good, bike]) for (let length = 0; length < bytes.length; length += 1 + (bytes === bike) * 4) assert.equal(unpackMount(text(bytes.subarray(0, length))), undefined, `${length} of ${bytes.length}`);
  assert.equal(unpackMount(text([...good, 0])), undefined);
  assert.equal(unpackMount(text([...bike, ...new Uint8Array(RECIPE_BYTES)])), undefined);
  let seed = 3, taken = 0;
  const next = (most) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * most); };
  /** What a stranger may pack who has the packer: numbers of all sizes in the place of some. */
  const changed = (source) => {
    const out = structuredClone(source), lists = [];
    const walk = (one) => { for (const [key, value] of Object.entries(one)) if (typeof value === 'number') lists.push([one, key]); else if (value && typeof value === 'object') walk(value); };
    walk(out);
    for (let k = next(6); k >= 0; k--) { const [one, key] = lists[next(lists.length)]; one[key] = next(3) ? next(5001) - 2500 : next(2) ? next(100) : -one[key]; }
    return out;
  };
  const sources = [all, unpackRecipe(bike)];
  for (let i = 0; i < 3000; i++) {
    let said;
    if (i % 2) try { said = compileRecipe(changed(sources[(i >> 1) % 2])); } catch { continue; }
    else {
      const bytes = i % 8 ? Uint8Array.from(i % 4 ? good : bike) : Uint8Array.from({ length: next(RECIPE_BYTES) }, () => next(256));
      if (i % 8) for (let k = next(4); k >= 0; k--) { const at = next(bytes.length); bytes[at] = next(2) ? bytes[at] ^ (1 << next(7)) : next(256); }
      else bytes[0] = RECIPE;
      // What is not as it would be packed is no mount, whatever it says.
      const design = unpackMount(text(bytes));
      try { said = compileRecipe(unpackRecipe(bytes)); } catch { continue; }
      assert.ok(!design || design.code === text(said.bytes));
    }
    assert.equal(unpackMount(text(said.bytes))?.code, text(said.bytes));
    if (taken++ % 20 === 0) cost('', unpackRecipe(said.bytes));
  }
  console.log(taken, 'of 3000 taken');
  assert.ok(taken > 100);
});
