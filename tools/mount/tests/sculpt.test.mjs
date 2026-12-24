// Run with node --test 'tools/mount/tests/*.test.mjs'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { after, test } from 'node:test';

// What it builds is kept apart from what people have built.
const kept = (process.env.MV_SCULPTS = mkdtempSync(path(tmpdir(), 'mount-kept-')));
after(() => rmSync(kept, { recursive: true, force: true }));
const { readSculpt, recipeSoup, soupOf, twice } = await import('../node.mjs');
const { FINISHES, sculpted, shapes } = await import('../sculpt.ts');
const { bounds, outlines, shares, surfaces } = await import('../measure.ts');
const { KINDS, own, pieces, proposals } = await import('../reduce.ts');
const { compileMount } = await import('../../../packages/engine/extras/avatar/MountDesign.ts');
const { mountGuide } = await import('../../../packages/engine/extras/avatar/MountGuide.ts');
const { help } = await import('../help.mjs');
const { loft, tube, turned, plate, box, ball, join, mirror, move, turn, row, ring, carve, rounded, arc, toLine, toEdge } = shapes;

const PLAIN = '#808890', X = [1, 0, 0];
/** What it holds, in cubic centimetres. Below 0 it is inside out. */
function volume({ at, index }) {
  let sum = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at.slice(index[i + k] * 3, index[i + k] * 3 + 3));
    sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return sum / 1000;
}
const near = (is, should, part = 0.02) => assert.ok(Math.abs(is - should) <= Math.abs(should) * part, `${is} and not ${should}`);
const size = (form) => { const [low, high] = bounds(soupOf(sculpted(({ part }) => part('one', PLAIN, 'paint', form)))); return low.map((n, k) => Math.round(high[k] - n)); };
const square = [[-100, 0], [100, 0], [100, 200], [-100, 200]];

test('each shape has the size its numbers say, and faces out', () => {
  near(volume(box([0, 100, 0, 200, 100, 300], 0)), 6000);
  near(volume(ball([0, 100, 0, 200, 200, 200])), (4 / 3) * Math.PI * 1000);
  near(volume(turned([[0, 0], [100, 0], [100, 50], [0, 50]], { at: [0, 300, 0], axis: X })), Math.PI * 500);
  near(volume(plate(square, { between: [-10, 10], bevel: 0 })), 800);
  near(volume(plate(square, { between: [-10, 10], bevel: 0, holes: [arc([0, 100], 50)] })), 800 - Math.PI * 50);
  near(volume(loft([[0, 300, -200, 100, 100], [0, 300, 200, 100, 100]], { section: 'square' })), 4000);
  near(volume(tube([[0, 300, -200, 100], [0, 300, 200, 100]])), Math.PI * 1000);
  // A wall and not a full pipe.
  near(volume(tube([[0, 300, -200, 100], [0, 300, 200, 100]], { open: true, thick: 5 })), Math.PI * (2500 - 2025) * 0.4, 0.06);
  assert.deepEqual([size(box([0, 100, 0, 200, 100, 300])), size(plate(square, { from: 'top', between: [0, 30] }))], [[200, 100, 300], [200, 30, 200]]);
  // The edges of an arch are further apart than its bevel is wide, and it stays open all the same.
  const arch = plate([...arc([0, 0], 300, 0, 180), ...arc([0, 0], 280, 180, 0)], { between: [-50, 50], bevel: 12 });
  near(volume(arch), (Math.PI / 2) * (900 - 784) * 10, 0.2);
});

test('what makes more of a form keeps it facing out', () => {
  const one = box([300, 100, 0, 100, 100, 100], 0), all = [mirror(one), row(one, 3, [0, 200, 0]), ring(one, 5, { axis: [0, 1, 0] }), move(one, [10, 20, 30]), turn(one, 30, { axis: X }), join(one, [one, one])];
  for (const [i, times] of [2, 3, 5, 1, 1, 3].entries()) near(volume(all[i]), times * 1000);
  assert.deepEqual(size(turn(box([0, 0, 0, 100, 200, 300], 0), 90, { axis: X })), [100, 300, 200]);
  assert.deepEqual([toLine([[0, 0], [100, 0]], 50, 30), toEdge(square, 0, 50) < 0, toEdge(square, 0, 300) > 0], [30, true, true]);
  near(rounded(square, 40).reduce((sum, [a, b], i, all) => { const [c, d] = all[(i + 1) % all.length]; return sum + (a * d - b * c) / 2; }, 0), 40000 - (4 - Math.PI) * 1600);
});

test('a seam takes away what is in it, and costs triangles only where it is', () => {
  const plain = box([0, 500, 0, 400, 400, 400], 0), wide = 20, seamed = carve(plain, ([, , z]) => (Math.abs(z) < wide / 2 ? -10 : 0), 4);
  near(volume(plain) - volume(seamed), (400 * 400 - 380 * 380) * wide / 1000, 0.25);
  const everywhere = carve(plain, ([x, y, z]) => Math.sin(x) + Math.sin(y) + Math.sin(z), 4);
  assert.ok(seamed.index.length < everywhere.index.length / 4, `${seamed.index.length / 3} ${everywhere.index.length / 3}`);
  assert.ok(seamed.at.every(Number.isFinite) && seamed.normal.every(Number.isFinite));
});

test('a colour that changes little by little takes few triangles, and a seam between two as many as it needs', () => {
  const grey = (n) => `#${Math.round(n).toString(16).padStart(2, '0').repeat(3)}`, slab = box([0, 500, 0, 1000, 20, 1000], 0), of = (color) => sculpted(({ part }) => part('slab', color, 'paint', slab)).parts[0];
  const [plain, blend, line, both] = [PLAIN, ([x]) => grey(60 + (x + 500) / 10), ([x]) => (x < 101 ? '#000000' : '#ffffff'), ([x]) => (Math.abs(x - 101) < 10 ? '#ff0000' : grey(60 + (x + 500) / 10))].map(of), count = ({ form }) => form.index.length / 3;
  assert.ok(count(blend) < 300 && count(line) > 800 && count(both) < count(line) * 4, [plain, blend, line, both].map(count).join(' '));
  // Whatever is between its corners has the colour that they blend to.
  const { form: { at, index }, dye } = blend;
  for (let t = 0; t < index.length; t += 3) {
    const mine = [0, 1, 2].map((k) => index[t + k]), x = mine.reduce((sum, i) => sum + at[i * 3], 0) / 3, told = Math.sqrt(mine.reduce((sum, i) => sum + (dye[i] & 255) ** 2, 0) / 3);
    assert.ok(Math.abs(told - (60 + (x + 500) / 10)) < 7, `${told} at ${x}`);
  }
});

test('what is wrong with a sculpt is said in words', () => {
  for (const [make, words] of [
    [undefined, /exports one function/], [() => {}, /no part/], [({ part }) => part('a', 'red', 'paint', box([0, 0, 0, 1, 1, 1])), /a/], [({ part }) => part('a', PLAIN, 'gold', box([0, 0, 0, 1, 1, 1])), /finish of a/],
    [({ part }) => part('a', PLAIN, 'paint'), /nothing to a/], [({ part }) => part('a', PLAIN, 'paint', row(turned([[0, 0], [9, 0], [9, 5], [0, 5]], { sides: 200 }), 6000, [0, 0, 1])), /million triangles/],
  ]) assert.throws(() => sculpted(make), words);
  // All that a sculpt is handed is told of, and what the guide names is there.
  for (const name of Object.keys(shapes)) assert.ok(help.includes(`${name}(`), name);
  for (const finish of FINISHES) assert.ok(help.includes(finish), finish);
});

const tank = loft([[0, 850, -500, 180, 140], [0, 890, -320, 360, 250], [0, 850, -60, 250, 180], [0, 800, 130, 240, 70]]);
const BIKE = ({ part }) => {
  part('tank', '#c81d2f', 'paint', tank);
  part('tank/cap', PLAIN, 'chrome', turned([[0, 0], [30, 0], [30, 12], [0, 12]], { at: [0, 1000, -320], axis: [0, 1, 0] }));
  part('pipe', PLAIN, 'metal', mirror(tube([[100, 700, -400, 40], [100, 400, -380, 40], [110, 150, -200, 44], [120, 160, 100, 50], [170, 300, 500, 60]])));
  part('wheel', '#202020', 'rubber', turned([[0, -40], [200, -40], [300, -65], [321, 0], [300, 65], [200, 40], [0, 40]], { at: [0, 321, -740], axis: X }));
  part('side', PLAIN, 'metal', plate([[-250, 300], [150, 260], [180, 470], [0, 560], [-280, 480]], { between: [90, 120], bevel: 0 }));
  part('case', PLAIN, 'satin', box([0, 300, 300, 200, 160, 240]));
};

test('the reduction gives the shape that a part was made as, in few bytes, and it is a recipe', () => {
  const sculpt = sculpted(BIKE), entries = [];
  for (const [name, kind, off, bytes] of [['tank', 'loft', 4, 60], ['pipe', 'tube', 3, 50], ['wheel', 'turned', 1, 40], ['side', 'plate', 1, 40], ['case', 'box', 3, 25]]) {
    const [best, ...others] = proposals(own(sculpt, name), name);
    assert.equal(best.kind, kind, name);
    assert.ok(best.off < off && best.bytes < bytes && others.length === KINDS.length - 1, `${name}: ${best.off} mm, ${best.bytes} bytes`);
    entries.push(JSON.parse(JSON.stringify(best.entry)));
  }
  assert.deepEqual([entries[0].mirror, entries[1].mirror, entries[1].finish, pieces(own(sculpt, 'pipe')).length], [undefined, true, 'metal', 1]);
  // All of them together are the sculpt again, as far as an outline goes.
  const source = { parts: entries }, made = compileMount(source), [a, b] = [soupOf(sculpt), recipeSoup(source, made.model.mesh)];
  for (const view of ['side', 'front', 'top']) { const { off, closed } = outlines(a, b, view); assert.ok(off < 8 && closed < 0.02, `${view} ${off}`); }
  assert.ok(proposals(own(sculpt, 'tank'), 'tank', { entries: 2 }, ['loft'])[0].entry.loft.length === 2);
});

test('the comparison says which way and how far something is off, and what is missing', () => {
  const both = (make) => soupOf(sculpted(make)), sculpt = both(({ part }) => { part('hull', PLAIN, 'paint', box([0, 500, 0, 400, 400, 1000], 0)); part('fin', PLAIN, 'paint', box([0, 750, 400, 20, 100, 100], 0)); });
  const same = outlines(sculpt, sculpt, 'side');
  assert.deepEqual([same.off, same.closed, same.worst], [0, 0, []]);
  const short = both(({ part }) => part('hull', PLAIN, 'paint', box([0, 500, 20, 400, 400, 960], 0))), { off, worst } = outlines(sculpt, short, 'side');
  assert.ok(off > 5 && off < 40);
  assert.match(worst[0].words, /too little at the top, near z \d+, y \d+: the sculpt has "fin" there/);
  assert.ok(worst.some(({ words }) => /^\d+ mm too little in front/.test(words)), worst.map(({ words }) => words).join('\n'));
  // Where there is a gap right in the middle of what is off, what is beside it is named.
  const slats = (deep) => both(({ part }) => part('slats', PLAIN, 'paint', Array.from({ length: 21 }, (_, i) => box([deep, 500, (i - 10) * 40, 100, 400, 30], 0)))), [spot] = surfaces(slats(0), slats(-40), 'right').worst;
  assert.match(spot.words, /^40 mm too deep near z -?\d+, y \d+: "slats" where the sculpt has "slats"$/);
  // Narrower, which the outline from the side cannot show.
  const flat = both(({ part }) => { part('hull', PLAIN, 'paint', box([0, 500, 0, 300, 400, 1000], 0)); part('fin', PLAIN, 'paint', box([0, 750, 400, 20, 100, 100], 0)); });
  assert.equal(outlines(sculpt, flat, 'side').off, 0);
  near(surfaces(sculpt, flat, 'right').off, 50, 0.15);
  near(shares(sculpt).reduce((a, b) => a + b, 0), 1, 0.001);
  // A grille that the recipe closes counts by itself.
  const grille = both(({ part }) => part('grille', PLAIN, 'paint', plate(square, { between: [0, 10], bevel: 0, holes: [arc([0, 100], 60)] }))), lid = both(({ part }) => part('lid', PLAIN, 'paint', plate(square, { between: [0, 10], bevel: 0 })));
  const shut = outlines(grille, lid, 'side');
  assert.ok(shut.off < 1 && shut.closed > 0.2 && /"lid" closes a gap/.test(shut.worst[0].words));
});

test('a sculpt that has not changed is not built again, and says where its rider sits', async () => {
  const folder = mkdtempSync(path(tmpdir(), 'mount-tool-')), file = path(folder, 'sculpt.mjs'), text = `// ${folder}\nexport const rider = { seat: [0, 690, 180] };\nexport default ({ part, box, ball }) => { globalThis.built = (globalThis.built ?? 0) + 1; part("a", "#335577", "paint", box([0, 500, 0, 400, 400, 1000])); part("b", "#ffffff", "glow", ball([0, 900, 0, 90, 90, 90])); };\n`;
  try {
    writeFileSync(file, text);
    const first = await readSculpt(file), again = await readSculpt(file);
    assert.deepEqual([globalThis.built, again.rider, again.triangles, again.parts.map(({ name, finish }) => [name, finish])], [1, { seat: [0, 690, 180] }, first.triangles, [['a', 'paint'], ['b', 'glow']]]);
    first.parts.forEach(({ form, dye }, i) => {
      assert.deepEqual([again.parts[i].form.index, again.parts[i].dye], [form.index, dye]);
      assert.ok(form.at.every((n, k) => Math.abs(n - again.parts[i].form.at[k]) < 0.001));
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
  assert.deepEqual([...twice('{"a": 1, "b": [{"a": 2}, {"a": "\\"a\\": 3", "c": {"a": 4}}], "c": {"a": 1, "d": "{", "a": 2}}')], ['"a"']);
});

test('the commands answer as the guide says', () => {
  const folder = mkdtempSync(path(tmpdir(), 'mount-tool-')), at = (name) => path(folder, name), tool = (name, ...rest) => spawnSync(process.execPath, [new URL(`../${name}.mjs`, import.meta.url).pathname, ...rest], { encoding: 'utf8' });
  try {
    writeFileSync(at('sculpt.mjs'), 'export default ({ part, box }) => {\n  part("hull", "#335577", "paint", box([0, 500, 0, 400, 400, 1000]));\n};\n');
    writeFileSync(at('wrong.mjs'), 'export default ({ part, box }) => {\n  part("hull", "#335577", "gold", box([0, 500, 0, 400, 400, 1000]));\n};\n');
    writeFileSync(at('typo.mjs'), 'export default ({ part, box }) => {\n  const size = 3;\n  part("hull", "#335577", "paint", box([0, 500, 0, 400, 400, 1000));\n};\n');
    writeFileSync(at('large.json'), JSON.stringify({ parts: [{ name: 'hull', color: '#335577', box: [0, 500, 0, 400, 360, 1000] }], paint: Array.from({ length: 150 }, (_, i) => ({ on: 'hull', color: '#ffffff', area: Array.from({ length: 14 }, (_, k) => [(k * k * 977 + i * 401) % 1900, (i * k * 731) % 1900]) })) }));
    writeFileSync(at('mount.json'), JSON.stringify({ wheels: { front: ['body', 0, 200, -400, 200, 80] }, parts: [{ name: 'hull', color: '#335577', box: [0, 500, 0, 400, 360, 1000] }, { joint: 'front', color: '#101010', mirror: true, at: [180, 200, -400], axis: X, turned: [[0, 0], [200, 0], [200, 60], [0, 60]] }] }));
    const alone = tool('look', at('sculpt.mjs'), '--check'), compared = tool('look', at('mount.json'), '--sculpt', at('sculpt.mjs'), '--check'), list = tool('look', at('mount.json'), '--list', '--check'), reduced = tool('reduce', at('sculpt.mjs')), wrong = tool('look', at('wrong.mjs'), '--check');
    assert.match(alone.stdout, /^OK: .* triangles in 1 parts\. 400 mm wide, 400 high and 1000 long\.\n.*seen\n\s+hull/);
    assert.match(compared.stdout, /^OK: \d+ \/ 4096 bytes[^]*Wheel "front" has a tyre on both sides[^]*side: [\d.]+ mm off on average[^]*mm too much/);
    assert.match(list.stdout, /bytes\s+off\s+seen\n\s+hull\s+\d+[^]*Bytes: \d+ in the parts, 0 in the paint and \d+ in all else/);
    const typo = tool('look', at('typo.mjs')), large = tool('look', at('large.json'), '--list'), turned = tool('look', at('sculpt.mjs'), '--turn', '1'), seat = tool('look', at('sculpt.mjs'), '--rider'), unknown = tool('look', at('mount.json'), '--truning', '1');
    assert.ok(typo.status === 1 && /typo\.mjs, line 3: /.test(typo.stderr), typo.stderr);
    assert.match(large.stderr, /^WRONG: \d+ \/ 4096 packed bytes\. .*The most take paint \d+ \(hull, area\) \d+; /);
    assert.match(large.stdout, /by its number:\n  \d+ \(hull, area\) \d+; /);
    assert.deepEqual([turned.status, seat.status, unknown.status], [2, 1, 2]);
    assert.match(seat.stderr, /export const rider/);
    // Words alone leave no picture behind.
    assert.ok(!existsSync(at('pictures')));
    assert.match(reduced.stdout, /hull .* as a box: [\d.]+ mm off on average[^]*"box":\[0,500,0,400,400,1000\]/);
    assert.ok(wrong.status === 1 && /wrong\.mjs, line 2: Choose the finish of hull/.test(wrong.stderr), wrong.stderr);
    for (const name of ['look', 'reduce']) assert.equal(tool(name, '--help').status, 0);
    assert.equal(tool('look').status, 2);
  } finally { rmSync(folder, { recursive: true, force: true }); }
  // What the guide has somebody type, the commands take.
  const usage = ['look', 'reduce'].map((name) => tool(name).stderr).join('\n');
  for (const [option] of mountGuide.matchAll(/(?<= )--(?!help|depth|branch|frozen|filter|dir)[a-z]+/g)) assert.ok(usage.includes(option), option);
});
