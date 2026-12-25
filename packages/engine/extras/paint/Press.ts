// THE PRESS: it has the graphics card store what was painted (./Painter) in a quarter of the bytes. A picture is cut into blocks of 4 by 4 pixels, and of each
// block only two colours are kept, and for each of its pixels where between those it lies. The graphics card reads such a picture as it is, as fast as any
// other or faster, so what is painted stays small for as long as it is there.
//
// It is a small program of the graphics card itself, and never goes through the page: it reads what the painter painted, writes the blocks into a buffer, and
// that is copied to the picture that is looked up. Computers read one kind of block and phones another, and WebGPU promises that there is one of
// the two. WebGL can do none of this, nor can a graphics card that may only do the least of WebGPU: `Press.of` then gives nothing, and all stays as it is painted.
import * as THREE from 'three/webgpu';

/** What it needs of WebGPU, which three.js keeps to itself. */
interface Card {
  features: ReadonlySet<string>;
  createBuffer(of: object): Buffer;
  createShaderModule(of: { code: string }): object;
  createBindGroupLayout(of: object): object;
  createPipelineLayout(of: object): object;
  createComputePipelineAsync(of: object): Promise<object>;
  createBindGroup(of: object): object;
  createCommandEncoder(): Encoder;
  queue: { writeBuffer(to: Buffer, at: number, from: Uint32Array<ArrayBuffer>): void; submit(of: object[]): void };
}
interface Buffer { destroy(): void }
interface Encoder {
  beginComputePass(of?: object): { setPipeline(of: object): void; setBindGroup(at: number, of: object): void; dispatchWorkgroups(x: number): void; end(): void };
  copyBufferToTexture(from: object, to: object, size: number[]): void;
  copyTextureToTexture(from: object, to: object, size: number[]): void;
  finish(): object;
}
interface Drawn { createView(of: object): object }
interface WebGPU { device?: Card; compatibilityMode?: boolean | null; get(texture: THREE.Texture): { texture: Drawn } }

/** A part of a picture that has layers: on which one, where it begins there and how wide it is, in pixels of the largest size. */
export interface Part { layer: number; x: number; y: number; wide: number }
/** One size of one layer that is pressed: from which of the two pictures, which size and layer of that and from where on there, how many of its pixels go into one, each way, and to which size and layer. */
interface Work { which: number; size: number; on: number; x: number; y: number; by: number; level: number; layer: number }

/** How many bytes a block has, how many pixels it is wide, and to what the bytes of a row of them have to come out. */
const BLOCK = 16, SIDE = 4, ROW = 256;
/** The most that is pressed at once, which is two pictures of twelve sizes each, how many numbers say what one of those is, and how many blocks the graphics card does together. */
const MOST = 24, TOLD = 12, GROUP = 64;
/** What WebGPU calls GPUShaderStage.COMPUTE, and GPUBufferUsage's UNIFORM, COPY_DST, STORAGE and COPY_SRC. */
const COMPUTE = 4, UNIFORM = 64, WRITTEN = 8, STORE = 128, READ = 4;
/** How many pixels the blocks have that so many pixels need. */
const whole = (pixels: number): number => Math.ceil(pixels / SIDE) * SIDE;

export class Press {
  static readonly #all = new WeakMap<THREE.WebGPURenderer, Press>();
  /** The one of a renderer, or nothing if its graphics card has none of this, or as long as `prepare` is not done. */
  static of(renderer: THREE.WebGPURenderer): Press | undefined { return Press.#all.get(renderer); }

  /** Has the graphics card build what it presses with, which takes a while on some, and is to be done before the first picture is kept. A renderer whose card cannot has none after this. */
  static async prepare(renderer: THREE.WebGPURenderer): Promise<void> {
    const { device, compatibilityMode } = renderer.backend as unknown as WebGPU, kind = !device || compatibilityMode ? undefined : device.features.has('texture-compression-astc') ? 'phone' : device.features.has('texture-compression-bc') ? 'computer' : undefined;
    if (!kind || Press.#all.has(renderer)) return;
    try {
      const takes = device!.createBindGroupLayout({ entries: [{ texture: { viewDimension: '2d-array' } }, { texture: { viewDimension: '2d-array' } }, { buffer: { type: 'storage' } }, { buffer: {} }].map((one, binding) => ({ ...one, binding, visibility: COMPUTE })) });
      const program = await device!.createComputePipelineAsync({ layout: device!.createPipelineLayout({ bindGroupLayouts: [takes] }), compute: { module: device!.createShaderModule({ code: code(kind) }), entryPoint: 'press' } });
      Press.#all.set(renderer, new Press(renderer, kind, takes, program));
    } catch (error) {
      console.warn('This graphics card does not press pictures, so they take up more of it:', error);
    }
  }

  readonly #renderer: THREE.WebGPURenderer;
  readonly #card: Card;
  readonly #kind: 'phone' | 'computer';
  readonly #takes: object;
  readonly #program: object;
  readonly #told: Buffer;
  readonly #numbers = new Uint32Array(TOLD * MOST);
  /** Where the blocks are on their way, and how many bytes there is room for. */
  #blocks?: Buffer;
  #room = 0;
  /** What two pictures are read by, for as long as the blocks go through the same buffer: mostly it is what the painter paints on. The first of them says which is the second. */
  #reads = new WeakMap<Drawn, object>();

  private constructor(renderer: THREE.WebGPURenderer, kind: 'phone' | 'computer', takes: object, program: object) {
    this.#renderer = renderer;
    this.#card = (renderer.backend as unknown as WebGPU).device!;
    this.#kind = kind;
    this.#takes = takes;
    this.#program = program;
    this.#told = this.#card.createBuffer({ size: this.#numbers.byteLength, usage: UNIFORM | WRITTEN });
  }

  /** An empty picture for what is pressed, with so many layers, and with all the sizes in which its smallest part, `least` pixels wide, still has a block of its own. */
  picture(wide: number, layers: number, least: number): THREE.CompressedArrayTexture {
    const many = least === wide ? Math.log2(wide) + 1 : Math.log2(least / SIDE) + 1;
    const sizes = Array.from({ length: many }, (_, level) => ({ data: undefined as unknown as Uint8Array, width: wide >> level, height: wide >> level }));
    const made = new THREE.CompressedArrayTexture(sizes, wide, wide, layers, (this.#kind === 'phone' ? THREE.RGBA_ASTC_4x4_Format : THREE.RGBA_BPTC_Format) as THREE.CompressedPixelFormat, THREE.UnsignedByteType);
    // What it holds comes from here alone, so nothing is sent for it.
    made.source.dataReady = false;
    made.needsUpdate = true;
    return made;
  }

  /** Presses what is painted at the beginning of both `sheets`, `painted` pixels wide, and has it be at a part of `to`, the second on the layer after the first. */
  press(sheets: readonly THREE.Texture[], painted: number, to: THREE.CompressedArrayTexture, part: Part): void {
    const encoder = this.#card.createCommandEncoder(), first = Math.log2(painted / part.wide);
    const all = [0, 1].flatMap((which) => this.#sizes(to, part).map((level): Work => ({ which, size: first + level, on: 0, x: 0, y: 0, by: 1, level, layer: part.layer + which })));
    this.#run(encoder, this.#drawn(sheets[0]), this.#drawn(sheets[1]), all, to, part);
    this.#card.queue.submit([encoder.finish()]);
  }

  /** Has what is on two layers of `from` be at a smaller part of `to` as well. */
  copy(from: THREE.CompressedArrayTexture, { layer, x, y, wide }: Part, to: THREE.CompressedArrayTexture, part: Part): void {
    const encoder = this.#card.createCommandEncoder(), first = Math.log2(wide / part.wide), [source, target] = [this.#drawn(from), this.#drawn(to)], last = from.mipmaps!.length - 1, missing: Work[] = [];
    for (const level of this.#sizes(to, part)) {
      const size = first + level;
      if (size <= last) encoder.copyTextureToTexture({ texture: source, mipLevel: size, origin: [x >> size, y >> size, layer] }, { texture: target, mipLevel: level, origin: [part.x >> level, part.y >> level, part.layer] }, [whole(part.wide >> level), whole(part.wide >> level), 2]);
      // It has no size as small as that, so it is made of the smallest there is.
      else for (const i of [0, 1]) missing.push({ which: 0, size: last, on: layer + i, x: x >> last, y: y >> last, by: 2 ** (size - last), level, layer: part.layer + i });
    }
    if (missing.length) this.#run(encoder, source, source, missing, to, part);
    this.#card.queue.submit([encoder.finish()]);
  }

  #drawn(texture: THREE.Texture): Drawn {
    this.#renderer.initTexture(texture);
    return (this.#renderer.backend as unknown as WebGPU).get(texture).texture;
  }

  #read(first: Drawn, second: Drawn): object {
    let read = this.#reads.get(first);
    if (!read) {
      const entries = [...[first, second].map((one) => one.createView({ dimension: '2d-array' })), { buffer: this.#blocks }, { buffer: this.#told }].map((resource, binding) => ({ binding, resource }));
      this.#reads.set(first, (read = this.#card.createBindGroup({ layout: this.#takes, entries })));
    }
    return read;
  }

  /** In which sizes a part is there. */
  #sizes(of: THREE.CompressedArrayTexture, { wide }: Part): number[] { return Array.from({ length: Math.min(of.mipmaps!.length, Math.log2(wide) + 1) }, (_, level) => level); }

  #run(encoder: Encoder, first: Drawn, second: Drawn, all: readonly Work[], to: THREE.CompressedArrayTexture, { x, y, wide }: Part): void {
    const card = this.#card, puts: [from: object, to: object, size: number[]][] = [], target = this.#drawn(to);
    let at = 0, count = 0;
    this.#numbers.fill(~0);
    for (const [i, { which, size, on, level, layer, ...from }] of all.entries()) {
      const blocks = whole(wide >> level) / SIDE, row = Math.ceil((blocks * BLOCK) / ROW) * ROW;
      this.#numbers.set([count, at / BLOCK, row / BLOCK, blocks, wide >> level, from.x, from.y, from.by, which, on, size], i * TOLD);
      puts.push([{ offset: at, bytesPerRow: row, rowsPerImage: blocks }, { texture: target, mipLevel: level, origin: [x >> level, y >> level, layer] }, [blocks * SIDE, blocks * SIDE, 1]]);
      at += row * blocks;
      count += blocks * blocks;
    }
    if (at > this.#room) {
      this.#blocks?.destroy();
      this.#blocks = card.createBuffer({ size: (this.#room = at), usage: STORE | READ });
      this.#reads = new WeakMap();
    }
    card.queue.writeBuffer(this.#told, 0, this.#numbers);
    // All sizes of both go in one pass: the graphics card would wait after each of many small ones, which takes longer than the blocks do.
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.#program);
    pass.setBindGroup(0, this.#read(first, second));
    pass.dispatchWorkgroups(Math.ceil(count / GROUP));
    pass.end();
    for (const [from, to, size] of puts) encoder.copyBufferToTexture({ ...from, buffer: this.#blocks }, to, size);
  }
}

/**
 * How a block is written down on a computer (BC7, its sixth and its fifth way) and on a phone (ASTC). Mostly it is two colours with their light and for each pixel
 * one of 16 or of 8 places between them (`one`). Where the numbers of a pixel do not go up and down together, one of the four gets places of its own, and then there
 * are only 4 or 3 of them (`two`): a surface that leans both ways, or a shadow across an edge between two colours.
 */
const WAYS = {
  computer: /* wgsl */ `
const MANY = 15.0;
const FEW = 3.0;
// Seven bits for each number, and the eighth is one for all four.
fn near(at: vec4f) -> vec4f {
  let even = min(round(at / 2), vec4f(127)) * 2;
  let odd = clamp(round((at - 1) / 2), vec4f(0), vec4f(127)) * 2 + 1;
  return select(odd, even, distance(even, at) <= distance(odd, at));
}
// The first pixel is always in the nearer half, since the highest bit of its place is not told.
fn one(ends: Ends) {
  let turned = steps[0] > 7;
  let a = vec4u(select(ends.a, ends.b, turned));
  let b = vec4u(select(ends.b, ends.a, turned));
  put(64, 7);
  for (var i = 0; i < 4; i++) { put(a[i] >> 1, 7); put(b[i] >> 1, 7); }
  put(a.x & 1, 1);
  put(b.x & 1, 1);
  for (var i = 0; i < 16; i++) { put(select(steps[i], 15 - steps[i], turned), select(4u, 3u, i == 0)); }
}
fn two(ends: Ends, lone: u32) {
  let turned = steps[0] > 1;
  let other = lones[0] > 1;
  var a = vec4u(select(ends.a, ends.b, turned));
  var b = vec4u(select(ends.b, ends.a, turned));
  let lowest = u32(select(ends.a[lone], ends.b[lone], other));
  let highest = u32(select(ends.b[lone], ends.a[lone], other));
  // The one by itself is told last, and what is last otherwise is in its place.
  a[lone] = a.w;
  b[lone] = b.w;
  put(32, 6);
  put((lone + 1) & 3, 2);
  for (var i = 0; i < 3; i++) { put(a[i] >> 1, 7); put(b[i] >> 1, 7); }
  put(lowest, 8);
  put(highest, 8);
  for (var i = 0; i < 16; i++) { put(select(steps[i], 3 - steps[i], turned), select(2u, 1u, i == 0)); }
  for (var i = 0; i < 16; i++) { put(select(lones[i], 3 - lones[i], other), select(2u, 1u, i == 0)); }
}`,
  phone: /* wgsl */ `
const MANY = 7.0;
const FEW = 2.0;
// A number is one of 192: up to 126 all but each fourth, and from there on the same from the other end.
fn near(at: vec4f) -> vec4f {
  let upper = at > vec4f(127.5);
  let low = select(at, 255 - at, upper);
  let whole = round(low);
  let gap = (vec4u(whole) & vec4u(3)) == vec4u(3);
  let found = min(select(whole, whole + select(vec4f(-1), vec4f(1), low > whole), gap), vec4f(126));
  return select(found, 255 - found, upper);
}
// Of such a number the six bits that stand for themselves, and one of three.
fn halves(value: u32) -> vec2u {
  let upper = value > 127;
  let low = select(value, 255 - value, upper);
  return vec2u(((low >> 2) << 1) | select(0u, 1u, upper), low & 3);
}
// Five that are one of three each, in eight bits.
fn five(a: u32, b: u32, c: u32, d: u32, e: u32) -> u32 {
  let three = select(select((c << 4) | (b << 2) | a, (b << 4) | (a << 2) | 3, c == 2), 12 | a, c == 2 && b == 2);
  return select(select((e << 7) | (d << 5) | three, (d << 7) | 96 | three, e == 2), ((three >> 2) << 5) | 28 | (three & 3), d == 2 && e == 2);
}
// The second has to be the lighter one, or it is read in another way.
fn lighter(ends: Ends) -> bool { return dot(ends.b.rgb, vec3f(1)) < dot(ends.a.rgb, vec3f(1)); }
fn one(ends: Ends) {
  let turned = lighter(ends);
  let a = vec4u(select(ends.a, ends.b, turned));
  let b = vec4u(select(ends.b, ends.a, turned));
  // 4 by 4 places of 3 bits each, of one part, whose colours are told with their light.
  put(83, 11);
  put(0, 2);
  put(12, 4);
  let v = array<vec2u, 8>(halves(a.x), halves(b.x), halves(a.y), halves(b.y), halves(a.z), halves(b.z), halves(a.w), halves(b.w));
  let first = five(v[0].y, v[1].y, v[2].y, v[3].y, v[4].y);
  let rest = five(v[5].y, v[6].y, v[7].y, 0, 0);
  put(v[0].x | ((first & 3) << 6), 8);
  put(v[1].x | (((first >> 2) & 3) << 6), 8);
  put(v[2].x | (((first >> 4) & 1) << 6), 7);
  put(v[3].x | (((first >> 5) & 3) << 6), 8);
  put(v[4].x | ((first >> 7) << 6), 7);
  put(v[5].x | ((rest & 3) << 6), 8);
  put(v[6].x | (((rest >> 2) & 3) << 6), 8);
  put(v[7].x | (((rest >> 4) & 1) << 6), 7);
  // The places come from the other end, turned around.
  for (var i = 0u; i < 16; i++) {
    cursor = 125 - i * 3;
    put(reverseBits(select(steps[i], 7 - steps[i], turned)) >> 29, 3);
  }
}
fn two(ends: Ends, lone: u32) {
  let turned = lighter(ends);
  let a = vec4u(select(ends.a, ends.b, turned));
  let b = vec4u(select(ends.b, ends.a, turned));
  put(1105, 11);
  put(0, 2);
  put(12, 4);
  for (var i = 0; i < 4; i++) { put(a[i] >> 1, 7); put(b[i] >> 1, 7); }
  cursor = 74;
  put(lone, 2);
  // Two for each pixel, one after the other, and five of them at a time.
  var all: array<u32, 35>;
  for (var i = 0; i < 16; i++) {
    all[i * 2] = select(steps[i], 2 - steps[i], turned);
    all[i * 2 + 1] = select(lones[i], 2 - lones[i], turned);
  }
  for (var i = 0u; i < 7; i++) {
    let many = select(8u, 4u, i == 6);
    let bits = five(all[i * 5], all[i * 5 + 1], all[i * 5 + 2], all[i * 5 + 3], all[i * 5 + 4]);
    cursor = 128 - i * 8 - many;
    put(reverseBits(bits) >> (32 - many), many);
  }
}`,
};

const code = (kind: keyof typeof WAYS): string => /* wgsl */ `
// Which block of all is its first, where its blocks go and how many are there in a row, how many it has each way and how many pixels; then where those come from (\`Work\`).
struct Told { first: u32, at: u32, row: u32, blocks: u32, wide: u32, x: u32, y: u32, by: u32, which: u32, on: u32, size: u32, none: u32 }
struct Ends { a: vec4f, b: vec4f }
struct Fit { ends: Ends, off: f32 }
@group(0) @binding(0) var colours: texture_2d_array<f32>;
@group(0) @binding(1) var lies: texture_2d_array<f32>;
@group(0) @binding(2) var<storage, read_write> pressed: array<vec4u>;
@group(0) @binding(3) var<uniform> list: array<Told, ${MOST}>;

var<private> dots: array<vec4f, 16>;
var<private> middle: vec4f;
var<private> spread: mat4x4f;
// Where between the two each pixel is, and where that number is that goes by itself.
var<private> steps: array<u32, 16>;
var<private> lones: array<u32, 16>;
var<private> block: vec4u;
var<private> cursor: u32;
fn put(value: u32, many: u32) {
  let word = cursor >> 5;
  let by = cursor & 31;
  block[word] |= value << by;
  if (by + many > 32) { block[word + 1] |= value >> (32 - by); }
  cursor += many;
}
${WAYS[kind]}
fn seven(at: vec4f) -> vec4f {
  let bits = vec4u(round(at * 127 / 255));
  return vec4f((bits << vec4u(1)) | (bits >> vec4u(6)));
}
fn part(step: f32, last: f32) -> f32 { return floor(step * 64 / last + 0.5) / 64; }
fn close(at: vec4f, last: f32) -> vec4f {
  let whole = clamp(at, vec4f(0), vec4f(255));
  if (last == MANY) { return near(whole); }
  return seven(whole);
}

// Finds the place of each pixel between the two, and says how far off all of them are, in the numbers that count.
fn lay(ends: Ends, last: f32, counts: vec4f) -> f32 {
  let way = (ends.b - ends.a) * counts;
  let long = max(dot(way, way), 0.001);
  var off = 0.0;
  for (var i = 0; i < 16; i++) {
    let step = round(clamp(dot(dots[i] - ends.a, way) / long, 0, 1) * last);
    let left = (dots[i] - mix(ends.a, ends.b, part(step, last))) * counts;
    steps[i] = u32(step);
    off += dot(left, left);
  }
  return off;
}

// The two that fit best to the places that the pixels have now.
fn better(ends: Ends, last: f32) -> Ends {
  var a = vec4f(0);
  var b = vec4f(0);
  var aa = 0.0;
  var ab = 0.0;
  var bb = 0.0;
  for (var i = 0; i < 16; i++) {
    let t = part(f32(steps[i]), last);
    let s = 1 - t;
    a += dots[i] * s;
    b += dots[i] * t;
    aa += s * s;
    ab += s * t;
    bb += t * t;
  }
  let all = aa * bb - ab * ab;
  if (all < 0.01) { return ends; }
  return Ends(close((a * bb - b * ab) / all, last), close((b * aa - a * ab) / all, last));
}

// Which way the numbers that count differ the most, and how much is left that lies aside of that.
fn along(counts: vec4f) -> vec4f {
  let much = vec4f(spread[0].x, spread[1].y, spread[2].z, spread[3].w) * counts;
  let most = max(max(much.x, much.y), max(much.z, much.w));
  if (most < 0.5) { return vec4f(0); }
  var axis = select(select(select(spread[3], spread[2], much.z == most), spread[1], much.y == most), spread[0], much.x == most) * counts;
  for (var i = 0; i < 3; i++) { axis = normalize(spread * axis * counts); }
  return axis;
}
fn aside(counts: vec4f) -> f32 {
  let axis = along(counts);
  return dot(vec4f(spread[0].x, spread[1].y, spread[2].z, spread[3].w), counts) - dot(axis, spread * axis);
}

fn fit(last: f32, counts: vec4f) -> Fit {
  let axis = along(counts);
  var low = 0.0;
  var high = 0.0;
  for (var i = 0; i < 16; i++) {
    let t = dot(dots[i] - middle, axis);
    low = min(low, t);
    high = max(high, t);
  }
  var ends = Ends(close(middle + axis * low, last), close(middle + axis * high, last));
  let best = Fit(ends, lay(ends, last, counts));
  ends = better(ends, last);
  let off = lay(ends, last, counts);
  if (off < best.off) { return Fit(ends, off); }
  lay(best.ends, last, counts);
  return best;
}

fn pixel(told: Told, at: vec2u) -> vec4f {
  if (told.which == 0) { return textureLoad(colours, at, told.on, told.size); }
  return textureLoad(lies, at, told.on, told.size);
}

@compute @workgroup_size(${GROUP}) fn press(@builtin(global_invocation_id) id: vec3u) {
  var which = 0u;
  while (which < ${MOST - 1} && id.x >= list[which + 1].first) { which++; }
  let told = list[which];
  let place = id.x - told.first;
  if (place >= told.blocks * told.blocks) { return; }
  let at = vec2u(place % told.blocks, place / told.blocks);
  for (var i = 0u; i < 16; i++) {
    let first = vec2u(told.x, told.y) + min(at * 4 + vec2u(i & 3, i >> 2), vec2u(told.wide - 1)) * told.by;
    for (var k = 0u; k < told.by * told.by; k++) { dots[i] += pixel(told, first + vec2u(k % told.by, k / told.by)) * 255; }
    dots[i] /= f32(told.by * told.by);
    middle += dots[i] / 16;
  }
  for (var i = 0; i < 16; i++) {
    let off = dots[i] - middle;
    spread += mat4x4f(off * off.x, off * off.y, off * off.z, off * off.w);
  }
  let whole = fit(MANY, vec4f(1));
  if (whole.off > ALONE) {
    let kept = steps;
    // The one that the others do best without.
    var lone = 0u;
    var least = 1e9;
    for (var i = 0u; i < 4; i++) {
      var counts = vec4f(1);
      counts[i] = 0;
      let left = aside(counts);
      if (left < least) { least = left; lone = i; }
    }
    var counts = vec4f(0);
    counts[lone] = 1;
    let single = fit(FEW, counts);
    lones = steps;
    let others = fit(FEW, 1 - counts);
    if (single.off + others.off < whole.off) {
      two(Ends(mix(others.ends.a, single.ends.a, counts), mix(others.ends.b, single.ends.b, counts)), lone);
    } else {
      steps = kept;
      one(whole.ends);
    }
  } else {
    one(whole.ends);
  }
  pressed[told.at + at.y * told.row + at.x] = block;
}
// How far off a block may be, all of its pixels together, before the other way is tried.
const ALONE = 200.0;`;
