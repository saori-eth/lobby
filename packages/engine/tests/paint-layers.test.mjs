// Where painted pictures are kept (../extras/paint/Layers.ts) and how they are pressed (Press.ts), on a graphics card that is played here: which cards can do it, that what they are asked for is
// what WebGPU allows, and that nothing is made twice. Whether the blocks are right is for a real one to say: apps/web/tests/press.mjs.
// Run with node --test packages/engine/tests/paint-layers.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const THREE = await import('three/webgpu');
const { Press } = await import('../extras/paint/Press.ts');
const { Pool, pictures } = await import('../extras/paint/Pool.ts');
const { Painter } = await import('../extras/paint/Painter.ts');
const { WallPictures, sheets } = await import('../extras/block/WallPictures.ts');
const { wallCanvas } = await import('../extras/block/wallWorker.ts');

/** A renderer that writes down what is asked of it. */
function played(features, { refuses = false, backend = {} } = {}) {
  const log = { made: new Set(), buffers: [], copies: [], moves: [], plain: [], passes: 0 };
  const device = {
    features: new Set(features), queue: { writeBuffer() {}, submit() {} },
    createBuffer: ({ size }) => { const one = { size, gone: false, destroy() { this.gone = true; } }; log.buffers.push(one); return one; },
    createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createBindGroup: () => ({}),
    createComputePipelineAsync: async () => { if (refuses) throw Error('not this shader'); return {}; },
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups(x) { assert.ok(Number.isInteger(x) && x > 0 && x <= 65535); log.passes++; }, end() {} }),
      copyBufferToTexture: (from, to, size) => log.copies.push({ from, to, size }), copyTextureToTexture: (from, to, size) => log.moves.push({ from, to, size }), finish: () => ({}),
    }),
  };
  const known = new Map(), get = (texture) => { if (!known.has(texture)) known.set(texture, { texture: { of: texture, createView: () => ({}) } }); return known.get(texture); };
  return { log, renderer: { backend: { device, compatibilityMode: false, get, ...backend }, initTexture: (texture) => log.made.add(texture), copyTextureToTexture: (...all) => log.plain.push(all) } };
}
const BC = 'texture-compression-bc', ASTC = 'texture-compression-astc', painted = () => new THREE.RenderTarget(1024, 1024, { count: 2 });
const fresh = () => { for (const node of [pictures, ...sheets]) node.value = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1); };

/** What WebGPU asks of a place on a picture of blocks: it is on whole blocks, and ends within that size of the picture, which has whole blocks too. */
function fits({ texture: { of }, mipLevel, origin: [x, y, layer] }, [wide, high, deep]) {
  const size = Math.ceil((of.image.width >> mipLevel) / 4) * 4;
  assert.ok(mipLevel < of.mipmaps.length, `there is no size ${mipLevel}`);
  for (const number of [x, y, wide, high]) assert.equal(number % 4, 0);
  assert.ok(wide > 0 && x + wide <= size && y + high <= size && layer + deep <= of.image.depth, `${[x, y, layer]} and ${[wide, high, deep]} on ${size} by ${of.image.depth}`);
}

test('a graphics card that has blocks for it presses, and any other keeps what was painted', async () => {
  for (const [features, format, how] of [
    [[BC], THREE.RGBA_BPTC_Format], [[ASTC, 'texture-compression-etc2'], THREE.RGBA_ASTC_4x4_Format], [['texture-compression-etc2']], [[]],
    [[BC], undefined, { refuses: true }], [[BC], undefined, { backend: { compatibilityMode: true } }], [[BC], undefined, { backend: { device: undefined } }],
  ]) {
    const { renderer } = played(features, how), warned = console.warn;
    assert.equal(Press.of(renderer), undefined);
    console.warn = () => {};
    try { await Press.prepare(renderer); } finally { console.warn = warned; }
    assert.equal(Press.of(renderer)?.picture(256, 2, 256).format, format);
  }
});

for (const light of [true, false]) test(`every place of ${light ? 'a phone' : 'a computer'} is pressed and moved as WebGPU allows`, async () => {
  fresh();
  const { log, renderer } = played([light ? ASTC : BC]), pool = new Pool(light), sheet = painted();
  await Press.prepare(renderer);
  const buffers = log.buffers.length;
  for (const place of pool.places) {
    log.copies.length = 0;
    pool.take(renderer, sheet, Math.min(1024, place.wide * 2), place);
    assert.equal(log.copies.length, 2 * 6 - 2 * Math.max(0, 5 - Math.log2(place.wide)));
    let end = 0;
    for (const { from: { buffer, offset, bytesPerRow, rowsPerImage }, to, size } of log.copies) {
      fits(to, size);
      assert.deepEqual([bytesPerRow % 256, offset % 16, offset >= end], [0, 0, true]);
      assert.ok(bytesPerRow >= size[0] * 4 && rowsPerImage * 4 >= size[1]);
      assert.equal(size[0], place.wide >> to.mipLevel, 'the smallest size of the smallest place still has a block of its own');
      end = offset + bytesPerRow * rowsPerImage;
      assert.ok(end <= buffer.size && !buffer.gone);
    }
  }
  const all = pictures.value, wide = pool.places.find((place) => place.wide === Math.max(...pool.places.map((one) => one.wide)));
  for (const to of pool.places.filter((place) => place.wide < wide.wide)) {
    log.moves.length = log.copies.length = 0;
    pool.move(renderer, wide, to);
    for (const { from, to, size } of log.moves) {
      fits(from, size);
      fits(to, size);
      // One size of one layer is never read and written by the same copy.
      assert.ok(from.mipLevel !== to.mipLevel);
    }
    for (const { to, size } of log.copies) fits(to, size);
    assert.equal(log.moves.length * 2 + log.copies.length, 12, 'both pictures in six sizes, from what is there or made of the smallest');
  }
  // Nothing is made for one more picture: the one with all of them stays, and the buffer grew to the largest and no further.
  assert.deepEqual([pictures.value === all, all.isCompressedArrayTexture, all.source.dataReady, log.plain.length], [true, true, false, 0]);
  assert.ok(log.buffers.length - buffers <= 4 && log.buffers.filter(({ gone }) => !gone).length === 2);
});

test('where nothing is pressed, all goes as three.js copies it, down to the last pixel', () => {
  fresh();
  const { log, renderer } = played([]), pool = new Pool(true), [place] = pool.places, small = pool.places.at(-1);
  pool.take(renderer, painted(), 1024, place);
  assert.deepEqual([pictures.value.isDataArrayTexture, log.plain.length, log.passes], [true, 2 * (Math.log2(place.wide) + 1), 0]);
  pool.move(renderer, place, small);
  for (const [from, to, box, at, level, onto] of log.plain.slice(-2 * (Math.log2(small.wide) + 1))) {
    assert.deepEqual([from === to, small.wide >> onto, level - onto], [true, box.max.x - box.min.x, Math.log2(place.wide / small.wide)]);
    assert.ok(at.x + small.wide <= 512 && at.y + small.wide <= 512);
  }
});

test('there are more walls where they are pressed, and they take up less', async () => {
  for (const [light, features, most] of [[true, [ASTC], 30], [true, [], 59], [false, [BC], 41], [false, [], 123]]) {
    fresh();
    const { renderer } = played(features), walls = new WallPictures(light);
    await Press.prepare(renderer);
    assert.equal(walls.idle, false, 'it is not known yet how many there is room for');
    walls.update(renderer, {});
    assert.ok(walls.idle && walls.megabytes <= most && walls.megabytes > most - 2, `${walls.megabytes} MB`);
  }
});

test('a wall is flat, so nothing is said of what is in the shade of what', () => {
  const sheet = wallCanvas({ wide: 300, high: 200, dye: '#808080', made: 'paint', strokes: [] });
  assert.deepEqual([sheet.cells, sheet.lost, sheet.steps.length > 0], [undefined, [], true]);
});

test('the painter writes into the buffers that it has, and makes others only for what is larger than all before', () => {
  const drawn = [], renderer = { backend: {}, autoClear: true, getRenderTarget: () => null, getClearColor: (color) => color, getClearAlpha: () => 1, setClearColor() {}, setRenderTarget() {}, clear() {}, render: ({ children: [{ geometry }] }) => drawn.push(geometry) };
  const painter = new Painter(), wall = (wide) => wallCanvas({ wide, high: 200, dye: '#808080', made: 'paint', strokes: [] });
  const paint = (sheet) => {
    painter.begin(sheet, 512);
    let done = false;
    for (let step = 0; step < 100 && !done; step++) done = painter.step(renderer, 1e9);
    assert.ok(done, 'it comes to an end');
    painter.end();
    return drawn.at(-1);
  };
  // Never `assert.equal` on two of these: to say how they differ, Node writes out all their numbers side by side, which took tens of gigabytes.
  const same = (a, b, why) => assert.ok(a === b, why);
  const first = wall(300), one = paint(first), { version } = one.index;
  same(paint(wall(250)), one, 'as large as the one before');
  assert.ok(one.index.version > version, 'what is in them is sent anew');
  const { corners, index } = first, larger = { ...first, corners: Float32Array.from([...corners, ...corners]), index: Uint32Array.from([...index, ...index]) }, two = paint(larger);
  same(two === one, false, 'larger than the one before');
  same(paint(first), two, 'smaller than the one before');
  painter.begin(first, 512);
  assert.deepEqual([two.index.count, two.attributes.uv.data.array === corners], [index.length, true]);
});
