// What tests/press.mjs asks of a page: presses made-up pictures (packages/engine/extras/paint/Press.ts) that take every way in which a block can be written, has
// three.js draw what came of them as the world's materials do, and says how far off that is.
import * as THREE from 'three/webgpu';
import { Fn, int, texture, uv, vec4 } from 'three/tsl';
import { Press, type Part } from 'mv-engine/extras/paint/Press';

type Color = number[];
const renderer = new THREE.WebGPURenderer();
await renderer.init();
await Press.prepare(renderer);
const press = Press.of(renderer), errors: string[] = [];
(renderer.backend as unknown as { device?: EventTarget }).device?.addEventListener('uncapturederror', (event) => errors.push((event as unknown as { error: Error }).error.message));

let seed = 7;
const chance = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32, any = (): number => Math.floor(chance() * 256), color = (): Color => [any(), any(), any(), any()];
const mix = (a: Color, b: Color, t: number): Color => a.map((v, i) => Math.round(v + (b[i] - v) * t)), sixteen = (one: (i: number) => Color): Color[] => Array.from({ length: 16 }, (_, i) => one(i));

function made(wide: number, at: (x: number, y: number) => Color): THREE.DataTexture {
  const data = new Uint8Array(wide * wide * 4);
  for (let y = 0; y < wide; y++) for (let x = 0; x < wide; x++) data.set(at(x, y), (y * wide + x) * 4);
  return Object.assign(new THREE.DataTexture(data, wide, wide), { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, needsUpdate: true });
}
/** The numbers of one size of one layer, as three.js draws them. */
async function drawn(of: THREE.Texture, level: number, layer: number, wide: number): Promise<Uint8Array> {
  Object.assign(of, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestMipmapNearestFilter });
  const target = new THREE.RenderTarget(wide, wide, { depthBuffer: false }), material = new THREE.NodeMaterial(), before = renderer.getRenderTarget();
  target.texture.colorSpace = THREE.NoColorSpace;
  material.fragmentNode = Fn(() => vec4(texture(of, uv()).depth(int(layer)).level(int(level)) as unknown as THREE.Node<'vec4'>))();
  const quad = new THREE.QuadMesh(material);
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(before);
  const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, wide, wide) as Uint8Array;
  target.dispose();
  material.dispose();
  return read;
}

/** What the sixteen pixels of a block are. */
const kinds: Record<string, (n: number) => Color[]> = {
  'one colour': () => { const c = color(); return sixteen(() => c); },
  'each grey': (n) => sixteen(() => Array(4).fill(n & 255)),
  'black and white': () => sixteen(() => Array(4).fill(chance() < 0.5 ? 0 : 255)),
  'two colours': () => { const a = color(), b = color(); return sixteen(() => (chance() < 0.5 ? a : b)); },
  'one pixel of another': (n) => { const a = color(), b = color(); return sixteen((i) => (i === (n & 15) ? b : a)); },
  'between two colours': () => { const a = color(), b = color(); return sixteen(() => mix(a, b, chance())); },
  ...Object.fromEntries(['red', 'green', 'blue', 'the fourth'].map((name, k) => [`${name} goes its own way`, () => {
    const a = color(), b = color(), c = any(), d = any();
    return sixteen(() => { const p = chance() < 0.5 ? [...a] : [...b]; p[k] = chance() < 0.5 ? c : d; return p; });
  }])),
};
/** Of each kind of block the most that any number of any pixel is off. */
async function blocks(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [name, block] of Object.entries(kinds)) {
    const all = Array.from({ length: 4096 }, (_, n) => block(n)), from = made(256, (x, y) => all[(y >> 2) * 64 + (x >> 2)][(y & 3) * 4 + (x & 3)]), to = press!.picture(256, 2, 256);
    press!.press([from, from], 256, to, { layer: 0, x: 0, y: 0, wide: 256 });
    const got = await drawn(to, 0, 1, 256), was = from.image.data as Uint8Array;
    out[name] = got.reduce((most, value, i) => Math.max(most, Math.abs(value - was[i])), 0);
    to.dispose();
    from.dispose();
  }
  return out;
}

/** Parts of a picture for many: how many pixels are not of the colour that their part has, with all beside each other, after some moved, and after others were made anew. */
async function parts(): Promise<number[]> {
  const to = press!.picture(512, 4, 128), all: { part: Part; color: Color }[] = [], out: number[] = [];
  for (let i = 0; i < 4; i++) all.push({ part: { layer: 0, x: (i & 1) * 256, y: (i >> 1) * 256, wide: 256 }, color: color() });
  for (let i = 0; i < 16; i++) all.push({ part: { layer: 2, x: (i & 3) * 128, y: (i >> 2) * 128, wide: 128 }, color: color() });
  const put = ({ part, color: c }: typeof all[number]) => press!.press([made(1024, () => c), made(1024, () => c.map((v) => 255 - v))], part.wide * 2, to, part);
  const look = async () => {
    let wrong = 0;
    for (let level = 0; level < 6; level++) for (let layer = 0; layer < 4; layer++) {
      const wide = 512 >> level, got = await drawn(to, level, layer, wide);
      for (const { part, color: c } of all) if (part.layer === (layer & 2)) for (let y = part.y >> level; y < (part.y + part.wide) >> level; y++) for (let x = part.x >> level; x < (part.x + part.wide) >> level; x++) {
        if ([0, 1, 2, 3].some((k) => Math.abs(got[(y * wide + x) * 4 + k] - (layer & 1 ? 255 - c[k] : c[k])) > 2)) wrong++;
      }
    }
    out.push(wrong);
  };
  all.forEach(put);
  await look();
  for (const [from, at] of [[0, 4], [3, 19], [1, 9]]) { press!.copy(to, all[from].part, to, all[at].part); all[at].color = all[from].color; }
  await look();
  for (const i of [1, 10]) { all[i].color = color(); put(all[i]); }
  await look();
  to.dispose();
  return out;
}

/** What moves to a smaller part, whose smallest sizes it has not got itself: how far off those are on average from what is pressed that small. */
async function moves(): Promise<number> {
  const from = made(1024, (x, y) => [x >> 2, y >> 2, 120, 200]), all = [0, 1, 2].map(() => press!.picture(1024, 2, 128)), [big, moved, fresh] = all;
  press!.press([from, from], 1024, big, { layer: 0, x: 0, y: 0, wide: 1024 });
  // A renderer without a graphics card knows what is pressed only once it was drawn.
  await drawn(big, 5, 0, 32);
  press!.copy(big, { layer: 0, x: 0, y: 0, wide: 1024 }, moved, { layer: 0, x: 0, y: 0, wide: 128 });
  press!.press([from, from], 1024, fresh, { layer: 0, x: 0, y: 0, wide: 128 });
  let most = 0;
  for (let level = 0; level < 6; level++) {
    const wide = 1024 >> level, own = 128 >> level, [a, b] = [await drawn(moved, level, 1, wide), await drawn(fresh, level, 1, wide)];
    let sum = 0;
    for (let y = 0; y < own; y++) for (let x = 0; x < own * 4; x++) sum += Math.abs(a[(y * wide) * 4 + x] - b[(y * wide) * 4 + x]);
    most = Math.max(most, sum / own / own / 4);
  }
  for (const one of all) one.dispose();
  return most;
}

/** A picture of its own on each layer, as walls have: how far off any of its sizes is, down to a single pixel. */
async function whole(): Promise<number> {
  const c = [200, 100, 50, 150], from = made(512, () => c), to = press!.picture(256, 4, 256);
  let most = 0;
  for (const layer of [0, 2]) press!.press([from, from], 512, to, { layer, x: 0, y: 0, wide: 256 });
  for (let level = 0; level <= 8; level++) for (const layer of [0, 3]) for (const [i, value] of (await drawn(to, level, layer, 256 >> level)).entries()) most = Math.max(most, Math.abs(value - c[i & 3]));
  to.dispose();
  return most;
}

Object.assign(window, { test: press ? { format: press.picture(4, 2, 4).format, blocks, parts, moves, whole, errors } : null });
document.title = 'ready';
