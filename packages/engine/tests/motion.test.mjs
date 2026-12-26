// What moves outside a block, from what an author writes to where the page draws it: the writer, the rule, the file, the parts of a building and what of it a ray meets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { test } from 'node:test';
import '../sandbox/inside/writer.js';
import './resolve-ts.mjs';
const { MeshBuilder } = globalThis.__mv_writer;

const { POSE, cutPaint, motionsOf, readShapes } = await import('../extras/block/ExteriorShapes.ts');
const { BAR, MOVES, bulkOf, hit, packed, partsOf, poseAt, stilled, turned } = await import('../extras/block/buildingParts.ts');
const { compressExterior, expandExterior } = await import('../extras/block/ExteriorDetail.ts');
const { pack, unpack } = await import('../extras/block/FacadePreview.ts');
const { Motions } = await import('../extras/block/BuildingMaterial.ts');
const mesh = await import('../wasm/mv_mesh_web.js');
mesh.initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });

const SIZE = [40, 40, 40], close = (a, b, by) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);
const drawn = (draw, height = SIZE[1]) => { const mesh = new MeshBuilder(height); draw(mesh); return new Uint8Array(mesh.finish().buffer); };
const read = (raw, size = SIZE) => ({ ...readShapes(raw, size), motions: motionsOf(raw, size[1]) });
/** Where a place of something is that moves. */
const placed = ({ move, turn, scale }, around, at) => turned(turn, at.map((n, i) => (n - around[i]) * scale[i])).map((n, i) => n + around[i] + move[i]);
const spin = { seconds: 20, at: (t) => ({ turn: [0, 0, 360 * t] }) };

test('what an author says of a motion is where the page has it, all the way round', () => {
  const way = (t) => ({ move: [6 * Math.sin(2 * Math.PI * t), 4 * t * (1 - t), 0], turn: [0, 360 * t, 20 * Math.sin(2 * Math.PI * t)], scale: [1, 1 + t * (1 - t), 1], glow: 0.5 + 0.5 * Math.cos(2 * Math.PI * t) });
  const raw = drawn((mesh) => {
    const goes = mesh.motion({ seconds: 30, keys: 32, around: [0, 20, 0], at: way });
    mesh.box(0, 1, 0, 20, 2, 20).moving(goes, (mesh) => mesh.box(3, 20, 0, 2, 2, 2, 0xffffff, 'emissive'), { delay: 7.5 });
  });
  const { shapes, motions: [motion] } = read(raw);
  assert.deepEqual(shapes.map(({ moves }) => moves), [undefined, { motion: 0, delay: 0.25, around: [0, 20, 0], still: false }]);
  assert.deepEqual([motion.loops, motion.steps, motion.poses.length], [120, false, (motion.parts + 1) * POSE]);
  const half = Math.PI / 360;
  for (let n = 0; n < 50; n++) {
    const t = n / 50, hour = (3 + t) / 120, { move, scale = 1, glow, turn: [, b, c] } = way(((t - 0.25) % 1 + 1) % 1), now = poseAt(motion.poses, 0, motion.parts, motion.loops, 0.25, hour);
    now.move.forEach((metres, i) => close(metres, move[i], 0.06));
    now.scale.forEach((large, i) => close(large, scale[i], 0.02));
    close(now.glow, glow, 0.01);
    const [sy, cy, sz, cz] = [Math.sin(b * half), Math.cos(b * half), Math.sin(c * half), Math.cos(c * half)];
    // Around y first and then around z, and either sign is the same turn.
    close(Math.abs(now.turn[0] * -sz * sy + now.turn[1] * cz * sy + now.turn[2] * sz * cy + now.turn[3] * cz * cy), 1, 1e-4);
  }
});

test('a motion is as large as its keys and a group as its fourteen bytes, and many can share one', async () => {
  const wheel = (cabins, keys) => drawn((mesh) => {
    const goes = mesh.motion({ seconds: 60, keys, at: (t) => ({ move: [12 * Math.sin(2 * Math.PI * t), 12 * Math.cos(2 * Math.PI * t), 0] }) });
    for (let n = 0; n < cabins; n++) mesh.moving(goes, (mesh) => mesh.box(0, 20, 0, 2, 2, 2), { delay: 60 * n / cabins });
  });
  assert.equal(wheel(24, 16).length, 24 * 18 + 6 + 4 + 16 * 6 + 2 + 24 * 14);
  const { exterior } = await compressExterior(wheel(24, 16));
  assert.ok(exterior.length < 420, `${exterior.length}`);
  // It comes back as it was, painted or not.
  for (const paint of [false, true]) {
    const raw = drawn((mesh) => {
      const look = paint && mesh.sheet({ size: [2, 2], color: '#405060' }), [turns, blinks] = [mesh.motion({ ...spin, around: [0, 20, 0] }), mesh.motion({ seconds: 2, keys: 2, blend: 'step', at: (t) => ({ glow: t === 0.5 ? 0 : 1 }) })];
      mesh.moving(blinks, (mesh) => mesh.box(0, 5, 12, 1, 1, 1, 0xff2200, 'emissive')).box(0, 1, 0, 20, 2, 20, 0x334455, look || 'matte').moving(turns, (mesh) => mesh.box(0, 20, 0, 12, 1, 1, 0x112233, look || 'metal').box(0, 20, 0, 1, 12, 1), { delay: -3 });
    });
    const expanded = await expandExterior((await compressExterior(raw)).exterior), { shapes, motions } = read(expanded.shapes);
    assert.equal(expanded.sheets.length, +paint);
    // The motions are numbered as they are first used, and the shapes are where they were.
    assert.deepEqual(shapes, read(raw).shapes);
    assert.deepEqual([motions[0].steps, motions[0].loops, motions[0].parts, motions[1].loops], [true, 1800, 2, 180]);
    assert.deepEqual(shapes.map(({ moves }) => moves?.still), [true, undefined, false, false]);
    close(shapes[2].moves.delay, 0.85, 1e-4);
  }
  // An outside in which nothing moves is as it was before there was any of this, and so is what its host sends.
  const box = drawn((mesh) => mesh.box(0, 1, 0, 1, 1, 1));
  assert.deepEqual([...inflateSync((await compressExterior(box)).exterior)], [1, 0, ...box]);
  assert.equal(cutPaint(drawn((mesh) => { mesh.motion(spin); mesh.box(0, 1, 0, 1, 1, 1); })).motion, undefined);
});

test('whoever writes a motion wrongly is told what to do', () => {
  const bad = (given, says) => assert.throws(() => drawn((mesh) => mesh.motion(given)), says);
  bad({ seconds: 5 }, /motion\(\): expected an object with seconds and at/);
  bad({ ...spin, seconds: 0.1 }, /motion\(\): seconds goes from 0\.5 to 600/);
  bad({ ...spin, speed: 3 }, /there is no speed, use seconds, keys, around, at and blend/);
  bad({ ...spin, blend: 'bounce' }, /choose the blend from smooth, straight, step/);
  bad({ ...spin, keys: 3 }, /turns by more than 100 degrees from one key to the next/);
  bad({ seconds: 5, at: () => ({}) }, /nothing of it ever moves/);
  bad({ seconds: 5, at: () => ({ rotate: [0, 0, 1] }) }, /at\(0\) has no rotate, use move, turn, scale and glow/);
  bad({ seconds: 5, at: (t) => ({ move: [0, t && NaN, 0] }) }, /at\(0\.063\)\.move is a list of 3 numbers/);
  bad({ seconds: 5, at: (t) => ({ glow: 1 + t }) }, /at\(0\.063\)\.glow goes from 0 to 1/);
  assert.throws(() => drawn((mesh) => mesh.moving({}, () => {})), /moving\(\): expected a motion of this mesh/);
  assert.throws(() => drawn((mesh) => { const other = new MeshBuilder(40).motion(spin); mesh.moving(other, () => {}); }), /expected a motion of this mesh/);
  assert.throws(() => drawn((mesh) => { const one = mesh.motion(spin); mesh.moving(one, () => mesh.moving(one, () => {})); }), /cannot have something in it that moves by itself/);
  assert.throws(() => drawn((mesh) => { const one = mesh.motion(spin); for (let n = 0; n < 257; n++) mesh.moving(one, (mesh) => mesh.box(0, 1, 0, 1, 1, 1)); }), /at most 256 moving groups/);
  // The rule goes by the whole way, and says which shape leaves its block.
  const raw = drawn((mesh) => mesh.moving(mesh.motion({ seconds: 9, at: (t) => ({ move: [0, 0, 19 * Math.sin(2 * Math.PI * t)] }) }), (mesh) => mesh.box(0, 5, 0, 1, 1, 1).box(0, 5, 0, 1, 1, 3)));
  assert.throws(() => read(raw), /shape 2 \(box\) is 0\.\d+ m beyond the (high|low) face of the block's box along z while it moves/);
});

test('something that starts anew goes on to its end, and one that comes back has no seam', () => {
  const at = (given, t) => { const { motions: [{ poses, parts, steps, loops }] } = read(drawn((mesh) => mesh.moving(mesh.motion({ seconds: 10, ...given }), (mesh) => mesh.box(0, 20, 0, 1, 1, 1)))); return poseAt(poses, 0, steps ? -parts : parts, loops, 0, t / loops); };
  const rises = { keys: 4, at: (t) => ({ move: [0, 12 * t, 0] }) };
  close(at(rises, 0.999).move[1], 12, 0.05);
  close(at(rises, 1).move[1], 0, 1e-6);
  close(at(rises, 0.5).move[1], 6, 0.01);
  const swings = { keys: 8, at: (t) => ({ move: [3 * Math.sin(2 * Math.PI * t), 0, 0] }) };
  const goes = (t) => (at(swings, t + 0.001).move[0] - at(swings, t).move[0]) / 0.001;
  close(goes(0.999), goes(1), 0.05);
  assert.ok(goes(1) > 16);
  // In steps it stays in each until the next, and straight on there is no curve.
  const steps = (blend) => ({ keys: 4, blend, at: (t) => ({ move: [4 * (t < 1 ? t : 0), 0, 0] }) });
  assert.deepEqual([0, 0.24, 0.26, 0.9].map((t) => at(steps('step'), t).move[0]), [0, 0, 1, 3]);
  close(at(steps('straight'), 0.875).move[0], 1.5, 1e-6);
});

test('parts that move are of forms of their own, with a box around all of their way', () => {
  const { shapes, motions } = read(drawn((mesh) => mesh.box(0, 1, 0, 2, 2, 2).moving(mesh.motion({ ...spin, around: [0, 20, 0] }), (mesh) => mesh.box(9, 20, 0, 2, 2, 2).cylinder([-9, 20, 0], [-9, 24, 0], 1, 1))));
  const parts = partsOf(shapes, 100, 50, 7, 0, motions), { batches, box } = packed(parts);
  assert.deepEqual(batches.map(({ form, motions }) => [form, motions.length]), [[BAR, 0], [MOVES + BAR, 1], [MOVES + 2, 1]]);
  assert.ok(box[0] <= 100 - 13 && box[3] >= 100 + 13 && box[1] <= 7 && box[4] >= 7 + 33 && box[0] > 60 && box[4] < 60, `${box}`);
  const { numbers, form } = batches[1], [{ poses }] = motions;
  assert.deepEqual([...numbers.subarray(12, 20)], [0, 0, 180, motions[0].parts, 100, 20, 50, 0]);
  // A ray finds it where it is: on the right at first, and a quarter of the way round above.
  const from = (x, y) => [x, y + 7, 80], meets = (at, hour) => { const [f, w] = stilled(12, numbers, 0, poses, 0, hour, at, [0, 0, -1]); return hit(form, numbers, 0, undefined, f, w); };
  close(meets(from(109, 20), 0), 29, 0.01);
  assert.equal(meets(from(100, 29), 0), undefined);
  close(meets(from(100, 29), 0.25 / 180), 29, 0.01);
  assert.equal(meets(from(109, 20), 0.25 / 180), undefined);
  // And its corners are where the pose puts them.
  const there = placed(poseAt(poses, 0, motions[0].parts, 180, 0, 0.125 / 180), [0, 20, 0], [9, 20, 0]);
  [9 * Math.SQRT1_2, 20 + 9 * Math.SQRT1_2, 0].forEach((n, i) => close(there[i], n, 0.01));
});

test('what goes from place to place gives no light and is in no preview, and what blinks shines as on the whole', () => {
  const { shapes, motions } = read(drawn((mesh) => {
    const [turns, blinks] = [mesh.motion({ ...spin, around: [0, 20, 0] }), mesh.motion({ seconds: 2, keys: 2, blend: 'step', at: (t) => ({ glow: t === 0.5 ? 0 : 1 }) })];
    mesh.box(0, 5, 0, 20, 10, 20).moving(turns, (mesh) => mesh.box(5, 20, 0, 8, 2, 2, 0xffffff, 'emissive')).moving(blinks, (mesh) => mesh.box(0, 5, 12, 8, 2, 2, 0xff8000, 'emissive'));
  }));
  const lit = bulkOf(shapes, 512, motions);
  assert.deepEqual(lit.map(({ colour }) => colour.toString(16)), ['ffffff', 'b45b00']);
  assert.equal(bulkOf(shapes, 512)[1].colour, 0xff8000);
  assert.equal(unpack(pack(shapes, SIZE), SIZE).length, 2);
  // An outside of which all moves still has one.
  assert.ok(pack(shapes.slice(1, 2), SIZE).length > 0);
});

test('motions share a row of the table if their poses are the same, and never by a key that somebody made to be', () => {
  const table = new Motions(), motion = (key, move) => ({ parts: 1, steps: false, loops: 60, key, poses: new Float32Array(2 * POSE).fill(move) });
  const rows = (at) => [...table.rows.subarray(at * table.long, at * table.long + 2 * POSE)], [slow, again, forged] = [motion('a', 1), motion('a', 1), motion('a', 2)];
  const [one, same, other] = [slow, again, forged].map((each) => table.take(each));
  assert.equal(same, one);
  assert.notEqual(other, one);
  assert.deepEqual([rows(one), rows(other)], [[...slow.poses], [...forged.poses]]);
  // Whoever lets go of one lets go of none of the others.
  table.leave(forged);
  table.leave(slow);
  assert.equal(table.take(motion('b', 3)), other);
  assert.deepEqual([table.take(slow), rows(one)], [one, [...slow.poses]]);
});

test('an author is told that something flashes too often or that too much moves, before the rule refuses it', () => {
  const lamp = (seconds, keys, glow) => drawn((mesh) => mesh.moving(mesh.motion({ seconds, keys, blend: 'step', at: (t) => ({ glow: glow(Math.round(t * keys) % 2) }) }), (mesh) => mesh.box(0, 5, 0, 1, 1, 1, 0xffffff, 'emissive')));
  // Three times a second, and so does the rule have it.
  assert.equal(read(lamp(2, 12, (odd) => (odd ? 0 : 1))).motions.length, 1);
  assert.throws(() => lamp(2, 14, (odd) => (odd ? 0 : 1)), /it flashes 3\.5 times a second, and at most 3 are allowed/);
  assert.equal(read(lamp(0.5, 14, (odd) => (odd ? 0.95 : 1))).motions.length, 1);
  assert.throws(() => drawn((mesh) => mesh.motion({ seconds: 0.5, keys: 4, blend: 'step', at: (t) => ({ scale: Math.round(t * 4) % 2 }) })), /it flashes 4 times a second/);
  const crowd = (many) => drawn((mesh) => { const goes = mesh.motion({ ...spin, around: [0, 5, 0] }); for (const some of [500, many]) mesh.moving(goes, (mesh) => { for (let i = 0; i < some; i++) mesh.box(0, 5, 0, 1, 1, 1); }); });
  assert.equal(read(crowd(12)).shapes.length, 512);
  assert.throws(() => crowd(13), /at most 512 shapes of an outside can move, and this makes it 513/);
});
