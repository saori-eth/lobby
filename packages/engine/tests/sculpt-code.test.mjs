// The file of a sculpted avatar (../extras/sculpt/SculptCode.ts): what goes in comes out, it is small, and nothing that a stranger may send in its place
// breaks whoever reads it or keeps them busy. Run it with `node --test packages/engine/tests/sculpt-code.test.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';
import { figure, joints, paint } from './sculpts.mjs';

const { NumberOdds, Odds, Packer, Unpacker } = await import('../extras/sculpt/SculptBits.ts');
const { groupNames, groupsOf, packSculpt, SCULPT_BYTES, TRIANGLES, unpackSculpt } = await import('../extras/sculpt/SculptCode.ts');
const { BONES, weights } = await import('../extras/sculpt/SculptBones.ts');
const { JOINT } = await import('../extras/avatar/AvatarSkeleton.ts');
const { LIMITS, strokesOf } = await import('../extras/sculpt/SculptStrokes.ts');

const made = (around) => { const one = figure(around); return { ...one, paint: strokesOf(paint, groupNames(one.parts)) }; };
/** The triangles by where their points are and which part they are of, each begun at the same corner, in one order. */
const shape = ({ place, part, index }) => {
  const at = (i) => [...place.subarray(i * 3, i * 3 + 3), part[i]].join(), all = [];
  for (let t = 0; t < index.length; t += 3) {
    const three = [0, 1, 2].map((k) => at(index[t + k])), first = three.indexOf([...three].sort()[0]);
    all.push([0, 1, 2].map((k) => three[(first + k) % 3]).join(' | '));
  }
  return all.sort();
};
/** Numbers that look as if they came by chance, and are the same every time. */
const chance = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };

test('bits, numbers and choices come back as they were written', () => {
  const next = chance(3);
  for (let round = 0; round < 60; round++) {
    const list = Array.from({ length: 1 + Math.floor(next() * 300) }, () => [Math.floor(next() * 4), Math.floor((next() - 0.5) * 2 ** (1 + next() * 18))]);
    const all = (io, write) => {
      const plain = new Odds(8), choice = new Odds(32), count = new NumberOdds(), signed = new NumberOdds();
      return list.map(([kind, value]) => {
        const n = write ? value : 0;
        if (kind === 0) return [kind, io.bit(plain, 1, n & 1)];
        if (kind === 1) return [kind, io.tree(choice, 5, n & 31)];
        return kind === 2 ? [kind, io.count(count, Math.abs(n))] : [kind, io.signed(signed, n)];
      });
    };
    const out = new Packer(), wrote = all(out, true), read = all(new Unpacker(out.bytes()), false);
    assert.deepEqual(read, wrote);
  }
});

test('an avatar comes back: its triangles, joints, parts and strokes, and how it faces within two degrees', () => {
  const one = made(), bytes = packSculpt(one), back = unpackSculpt(bytes);
  assert.ok(back);
  assert.deepEqual(shape(back), shape(one));
  assert.deepEqual(back.joints, joints);
  assert.deepEqual(back.parts, one.parts.map(({ dye, made, moves }) => ({ dye, made, moves })));
  assert.deepEqual(back.paint, one.paint);
  const facing = new Map(one.part.reduce((all, _, i) => [...all, [one.place.subarray(i * 3, i * 3 + 3).join(), i]], []));
  for (let i = 0; i < back.part.length; i++) {
    const was = facing.get(back.place.subarray(i * 3, i * 3 + 3).join()), dot = [0, 1, 2].reduce((sum, k) => sum + back.normal[i * 3 + k] * one.normal[was * 3 + k], 0);
    assert.ok(dot > Math.cos((2 * Math.PI) / 180), `point ${i} faces ${dot}`);
  }
  // It takes about three bytes for each triangle and some twenty for each stroke, and is the same when it is packed once more.
  assert.ok(bytes.length < (one.index.length / 3) * 4 + one.paint.length * 30, `${bytes.length} bytes for ${one.index.length / 3} triangles`);
  assert.deepEqual(unpackSculpt(packSculpt(back)), unpackSculpt(packSculpt(unpackSculpt(packSculpt(back)))));
});

test('edges that more than two triangles share, holes and doubled triangles come back too', () => {
  const one = made(8), [a, b, c] = one.index;
  // A fin on an edge that has two triangles, a triangle twice, one turned around, and a hole.
  const index = Uint32Array.from([...one.index.subarray(0, 90), ...one.index.subarray(96), a, b, 40, a, b, 60, a, b, c, a, c, b]);
  const back = unpackSculpt(packSculpt({ ...one, index }));
  assert.deepEqual(shape(back), shape({ ...one, index }));
});

test('an author is told what is wrong', () => {
  const one = made();
  const refused = (change, said) => assert.throws(() => packSculpt({ ...one, ...change }), said);
  refused({ index: new Uint32Array((TRIANGLES + 1) * 3) }, /at most 5,000: cut it down/);
  refused({ place: one.place.map((n) => n / 1000) }, /600 mm tall/);
  refused({ place: one.place.map((n) => n * 2) }, /Keep it within/);
  refused({ joints: { ...joints, knee: [100, 1000, 0] } }, /go up from the ankle/);
  refused({ joints: { ...joints, shoulder: [-170, 1360, 10] } }, /right side/);
  refused({ paint: [] }, /not painted/);
  refused({ parts: [] }, /0 parts/);
  const names = groupNames(one.parts);
  assert.deepEqual(names, ['coat', 'trousers', 'face', 'boots', 'coat-arms']);
  assert.throws(() => strokesOf([{ on: 'hat', color: '#ffffff' }], names), /stroke 1: no part has the name hat. There are coat, /);
  assert.throws(() => strokesOf([{ colour: '#ffffff' }], names), /has no field colour/);
  assert.throws(() => strokesOf([{ on: 'coat' }], names), /changes nothing/);
  assert.throws(() => strokesOf([{ line: [[0, 0], [1, 1]], color: '#ffffff' }], names), /say its width/);
  assert.throws(() => strokesOf(Array.from({ length: LIMITS.paint + 1 }, () => ({ color: '#ffffff' })), names), /at most 160 strokes/);
});

test('whatever a stranger sends is read quickly, and is nothing unless it is whole', () => {
  const good = packSculpt(made()), next = chance(11);
  let slowest = 0;
  const read = (bytes) => { const from = performance.now(), one = unpackSculpt(bytes); slowest = Math.max(slowest, performance.now() - from); return one; };
  assert.ok(read(good));
  assert.equal(read(new Uint8Array(0)), undefined);
  assert.equal(read(new Uint8Array(SCULPT_BYTES + 1)), undefined);
  for (const byte of [0, 255, 16, 17, 85]) assert.equal(read(new Uint8Array(SCULPT_BYTES).fill(byte)), undefined);
  for (let i = 0; i < 400; i++) {
    const cut = good.subarray(0, Math.floor(next() * (good.length - 12)));
    assert.equal(read(cut), undefined, `cut to ${cut.length}`);
    const noise = Uint8Array.from({ length: 1 + Math.floor(next() * 4000) }, (_, k) => (k ? next() * 256 : good[0]));
    assert.equal(read(noise), undefined);
    const hurt = good.slice();
    for (let k = 0; k <= i % 4; k++) hurt[Math.floor(next() * hurt.length)] ^= 1 << Math.floor(next() * 8);
    // A changed bit near the end may only change a colour, and then what is read is still sound.
    const one = read(hurt);
    if (one) assert.ok(one.index.every((n) => n < one.part.length) && one.part.every((n) => n < one.parts.length) && one.place.every(Number.isFinite) && one.paint.every(({ on = [] }) => on.every((n) => n < groupsOf(one.parts).length)));
  }
  assert.ok(slowest < 500, `one took ${slowest.toFixed()} ms`);
});

test('every point goes with bones near it, and its shares add up', () => {
  const one = made(), { bones, much, arms } = weights(one.joints, one.parts, one.place, one.part);
  for (let i = 0; i < one.part.length; i++) {
    assert.equal(much.subarray(i * 4, i * 4 + 4).reduce((sum, n) => sum + n, 0), 255);
    assert.ok(bones.subarray(i * 4, i * 4 + 4).every((bone) => bone < BONES));
    // Nothing of the head goes with a leg, and hands are on arms.
    if (one.part[i] === 2) assert.equal(much[i * 4], 255);
    if (one.part[i] === 0 && Math.abs(one.place[i * 3]) > 300) assert.equal(arms[i], 1);
    if (one.part[i] !== 0) assert.equal(arms[i], 0);
  }
});

test('a low sleeve of a long coat goes with the arm alone, and what hangs at the hip with no arm', () => {
  const joints = { neck: [0, 1262, 15], head: [0, 1347, 10], shoulder: [190, 1165, 8], elbow: [310, 987, 19], wrist: [413, 823, -12], hip: [92, 800, 4], knee: [104, 430, -6], ankle: [112, 105, 12] };
  const parts = [{ moves: ['body', 'arms', 'legs'] }, { moves: ['body'] }], place = [400, 800, -10, -400, 790, 0, 180, 700, -100, 235, 900, -120, -235, 750, -120], { bones, much, arms } = weights(joints, parts, place, [0, 0, 0, 1, 1]);
  const shares = (point) => new Map([0, 1, 2, 3].map((k) => [bones[point * 4 + k], much[point * 4 + k]]).filter(([, share]) => share));
  assert.deepEqual([...arms], [1, 1, 0, 0, 0]);
  for (const sleeve of [0, 1]) assert.equal([...shares(sleeve)].filter(([bone]) => bone >= JOINT.leftUpperLeg && bone <= JOINT.rightFoot).length, 0, 'a sleeve below the hip');
  assert.ok((shares(2).get(JOINT.rightUpperLeg) ?? 0) > 150, 'the skirt of the coat goes with the leg');
  for (const lantern of [3, 4]) assert.equal([...shares(lantern)].filter(([bone]) => bone >= JOINT.leftUpperArm && bone <= JOINT.rightHand).length, 0, 'a lantern at the belt');
});
