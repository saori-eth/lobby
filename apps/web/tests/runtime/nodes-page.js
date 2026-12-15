// The page of the node-table test (nodes.mjs drives it; see there for what is checked and how to run it).
//
// It stands where three of the runtime's parts stand, with as little of its own as it can:
//  - the sandbox: the kit (engine/sandbox/kit/tsl.js) is evaluated here, in the page, as the classic
//    script it is. No sandbox is needed to test what it writes.
//  - the inside runtime and the gate: `cross()` below encodes a surface's nodes with the kit, makes
//    the `uni` and `mat` items, passes every table through JSON (so only plain data is left) and
//    through checkTable, as the gate does.
//  - the mirror and the scene: `alive` below gives buildMaterial the textures and uniforms by id,
//    and a mirror, a scene colour and a bloom made of three's own reflector, pass and BloomNode.
// It exposes `window.api`, which nodes.mjs calls one case at a time.
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { bloom as threeBloom } from 'three/addons/tsl/display/BloomNode.js';
import kitText from 'mv-engine/sandbox/kit/tsl.js?raw';
import { buildMaterial, buildNode, buildUniform } from 'mv-engine/sandbox/materials.ts';
import { BUILDABLE } from 'mv-engine/sandbox/nodes.ts';
import { OPS, checkTable, tableCost, tableTextures } from 'mv-engine/sandbox/ops.ts';
import { LIMITS, MAT, MAT_COLORS, MAT_MAPS, MAT_NODES, MAT_NUMBERS } from 'mv-engine/sandbox/wire.ts';
import { STREET, surfaces } from './nodes-surfaces.js';

const query = new URLSearchParams(location.search), GL = query.has('gl');
const errors = [];
for (const level of ['error', 'warn']) { const was = console[level].bind(console); console[level] = (...a) => { errors.push(a.map(String).join(' ').slice(0, 400)); was(...a); }; }
addEventListener('error', (e) => errors.push(`uncaught: ${e.message}`));
addEventListener('unhandledrejection', (e) => errors.push(`rejected: ${String(e.reason).slice(0, 300)}`));

new Function(kitText)();
const kit = self.__mv_tsl;

const W = 320, H = 240;
const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('gpu'), antialias: false, forceWebGL: GL });
await renderer.init();
renderer.shadowMap.enabled = true;
const backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
const target = new THREE.RenderTarget(W, H); target.texture.colorSpace = THREE.SRGBColorSpace;
const big = new THREE.RenderTarget(1280, 720);

// ---------- what the street's surfaces read: textures made in code, lights ----------
let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
function noiseTexture(N = 128) {
  const d = new Uint8Array(N * N * 4); let a = [0, 0, 0, 0];
  for (let i = 0; i < N * N; i++) for (let c = 0; c < 4; c++) { a[c] = a[c] * 0.6 + rnd() * 0.4; d[i * 4 + c] = Math.min(255, (a[c] * 0.5 + rnd() * 0.5) * 255); }
  const tx = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.magFilter = THREE.LinearFilter; tx.minFilter = THREE.LinearMipmapLinearFilter; tx.generateMipmaps = true; tx.needsUpdate = true; return tx;
}
function canvasTexture(draw, srgb) { const c = new OffscreenCanvas(256, 256), g = c.getContext('2d'); draw(g); const tx = new THREE.CanvasTexture(c); if (srgb) tx.colorSpace = THREE.SRGBColorSpace; tx.flipY = !srgb ? false : true; return tx; }
const noiseTex = noiseTexture();
const markTex = canvasTexture((g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256); g.fillStyle = '#fff'; for (let i = 0; i < 256; i += 32) g.fillRect(i, 0, 12, 256); g.fillRect(0, 120, 256, 10); }, false);
const atlasTex = canvasTexture((g) => { for (let i = 0; i < 16; i++) { g.fillStyle = `hsl(${i * 23}, 80%, 55%)`; g.fillRect((i % 4) * 64, (i >> 2) * 64, 64, 64); } g.fillStyle = '#fff'; g.font = '40px sans-serif'; g.fillText('mv', 20, 140); }, true);
const lights = Array.from({ length: 18 }, (_, i) => ({ p: [rnd() * 20 - 10, 1 + rnd() * 5, rnd() * 14 - 10], c: new THREE.Color().setHSL(i / 18, 0.9, 0.55).getHex(), i: 8 + rnd() * 50 }));
const lamps = [[-6, 7.5, 1.5], [7, 7.5, -1.5]];

// ---------- the crossing: what the inside runtime, the gate and the mirror will do ----------
const texIds = new Map(), texById = new Map(), uniIds = new Map(), uniById = new Map();
const ctx = {
  tex(t) { let id = texIds.get(t); if (id === undefined) { id = texIds.size + 1; texIds.set(t, id); texById.set(id, t); } return id; },
  uni(h) {
    let id = uniIds.get(h);
    if (id === undefined) {
      id = uniIds.size + 1; uniIds.set(h, id);
      const value = new Float32Array(h.count * { float: 1, vec2: 2, vec3: 3, vec4: 4 }[h.type]); h.read(value);
      uniById.set(id, { kit: h, value, handle: buildUniform({ k: 'uni', id, type: h.type, count: h.count, value }) });
    }
    return id;
  },
};
/** What the inside runtime does every frame: read each uniform and hand on what it holds. */
function syncUniforms() { for (const u of uniById.values()) { u.kit.read(u.value); u.handle.set(u.value, 0); } }
let mirrorMode = 'constant', rigNow = null;
/** The mirror, for both sides: a constant colour moved by the distortion (so that the distortion shows), or three's reflector. */
function mirror(y, resolution, distort) {
  if (mirrorMode === 'constant') return TSL.vec4(TSL.vec3(0.2, 0.35, 0.6).add(distort ? TSL.vec3(distort, 0).mul(8) : 0), 1);
  const r = TSL.reflector({ resolutionScale: resolution }); r.target.rotateX(-Math.PI / 2); r.target.position.y = y; if (distort) r.uvNode = r.uvNode.add(distort); rigNow.scene.add(r.target); return r;
}
let passNow = null;
const alive = { tex: (id) => texById.get(id), uni: (id) => uniById.get(id)?.handle, mirror, sceneColor: () => passNow, bloom: (n, s, r, t) => threeBloom(n, s, r, t) };
const liveIds = (kind, id) => kind === 'tex' ? texById.has(id) : uniById.has(id);
const plain = (table) => JSON.parse(JSON.stringify(table));

/** A surface written against the kit becomes a `mat` item, as it will cross. Returns the item and what its tables weigh. */
function cross(name, desc, limits = LIMITS) {
  const p = desc.params ?? {}, item = { k: 'mat', id: 1, name, type: desc.type, num: {}, colors: {}, flags: 0, maps: {}, nodes: {} }, sizes = {};
  if (p.transparent) item.flags |= MAT.TRANSPARENT; if (p.side === THREE.BackSide) item.flags |= MAT.SIDE_BACK; if (p.side === THREE.DoubleSide) item.flags |= MAT.SIDE_DOUBLE;
  if (p.blending === THREE.AdditiveBlending) item.flags |= MAT.ADDITIVE; if (p.depthWrite === false) item.flags |= MAT.NO_DEPTH_WRITE; if (p.vertexColors) item.flags |= MAT.VERTEX_COLORS; if (p.fog === false) item.flags |= MAT.NO_FOG;
  for (const k of ['opacity', 'roughness', 'metalness', 'envMapIntensity', 'clearcoat', 'clearcoatRoughness']) if (p[k] !== undefined) item.num[k] = p[k];
  if (p.color !== undefined) { const c = new THREE.Color(p.color); item.colors.color = [c.r, c.g, c.b]; }
  for (const [key, node] of Object.entries(desc.nodes)) {
    const table = plain(kit.encode(node, ctx)), use = desc.type === 'post' ? 'post' : 'surface';
    const why = checkTable(table, limits, liveIds, use);
    if (why !== null) throw new Error(`${name}.${key} refused: ${why}`);
    item.nodes[key] = table; sizes[key] = { entries: table.length, cost: tableCost(table), depth: depthOf(table), textures: tableTextures(table).length };
  }
  return { item, sizes };
}
const CLASSES = { standard: THREE.MeshStandardNodeMaterial, physical: THREE.MeshPhysicalNodeMaterial, basic: THREE.MeshBasicNodeMaterial, sprite: THREE.SpriteNodeMaterial };
/** The same surface made with three's own means: three's constructor with its parameters, and the nodes set on it. */
function direct(desc) { const m = new CLASSES[desc.type](desc.params ?? {}); Object.assign(m, desc.nodes); return m; }

// ---------- what the surfaces are drawn on ----------
function withColor(g) { const p = g.attributes.position, c = new Float32Array(p.count * 3), k = new THREE.Color(); for (let i = 0; i < p.count; i++) { k.setHSL((p.getX(i) * 0.13 + p.getY(i) * 0.21 + 10) % 1, 0.6, 0.6); c.set([k.r, k.g, k.b], i * 3); } g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; }
let envTexture = null;
function lit(scene) {
  scene.add(new THREE.HemisphereLight(0x8aa4ff, 0x30241c, 1.2));
  const a = new THREE.PointLight(0xffd0a0, 60, 30, 1.8); a.position.set(STREET[0] + 3, 4, STREET[2] + 4); scene.add(a);
  const s = new THREE.SpotLight(0xcfe0ff, 170, 22, 1.05, 0.7, 1.7); s.position.set(STREET[0] - 3, 7.5, STREET[2] + 1.5); s.target.position.set(STREET[0] - 3, 0, STREET[2] + 1.5); s.castShadow = true; s.shadow.mapSize.set(512, 512); s.shadow.bias = -0.0015; scene.add(s, s.target);
  if (envTexture === null) { const es = new THREE.Scene(); es.background = new THREE.Color(0x20304c); const add = (c, x, y, z) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(4, 3), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(5), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); es.add(m); }; add(0xff5a22, 8, 2, -6); add(0x35f0ff, -8, 3, 4); add(0xffffff, 0, 9, 0); const pm = new THREE.PMREMGenerator(renderer); envTexture = pm.fromScene(es, 0.03).texture; pm.dispose(); }
  scene.environment = envTexture; scene.environmentIntensity = 0.6; scene.background = new THREE.Color(0x04060b);
}
const look = (from, to, fov = 55) => { const c = new THREE.PerspectiveCamera(fov, W / H, 0.05, 400); c.position.set(from[0] + STREET[0], from[1], from[2] + STREET[2]); c.lookAt(to[0] + STREET[0], to[1], to[2] + STREET[2]); c.updateMatrixWorld(true); return c; };
function quads(n, fill) { const pos = new Float32Array(n * 12), corner = new Float32Array(n * 8), r4 = new Float32Array(n * 4), idx = new Uint32Array(n * 6); for (let i = 0; i < n; i++) fill(i, pos, corner, r4, idx); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2)); g.setAttribute('aRnd', new THREE.BufferAttribute(r4, 1)); g.setIndex(new THREE.BufferAttribute(idx, 1)); return g; }
const RIGS = {
  shape() {
    const scene = new THREE.Scene(), root = new THREE.Group(); root.position.set(...STREET); scene.add(root); lit(scene);
    const parts = [new THREE.Mesh(withColor(new THREE.TorusKnotGeometry(0.9, 0.32, 160, 24))), new THREE.Mesh(withColor(new THREE.BoxGeometry(7, 0.3, 5))), new THREE.Mesh(withColor(new THREE.BoxGeometry(7, 4, 0.3)))];
    parts[0].position.set(0, 1.7, 0); parts[1].position.set(0, 0.15, 0); parts[2].position.set(0, 2, -2); for (const m of parts) { m.castShadow = m.receiveShadow = true; root.add(m); }
    return { scene, camera: look([1.5, 2.4, 4.6], [0, 1.4, 0]), parts, set: (m) => { for (const x of parts) x.material = m; } };
  },
  ground() {
    const scene = new THREE.Scene(), root = new THREE.Group(); root.position.set(...STREET); scene.add(root); lit(scene);
    const gm = new THREE.Mesh(new THREE.PlaneGeometry(80, 80)); gm.rotation.x = -Math.PI / 2; gm.receiveShadow = true; root.add(gm);
    [[0xff2bd6, -3, -5], [0x35f0ff, 1, -7], [0xffc030, 4, -4], [0xe6fff0, -7, -6]].forEach(([c, x, z]) => { const b = new THREE.Mesh(new THREE.BoxGeometry(1.5, 3, 0.4), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(2) })); b.position.set(x, 1.5, z); root.add(b); });
    return { scene, camera: look([8.6, 1.62, 2.3], [-3.5, 1.0, -6.5], 58), set: (m) => { gm.material = m; } };
  },
  sky() { const scene = new THREE.Scene(), sky = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 12)); sky.position.set(...STREET); scene.add(sky); return { scene, camera: look([0, 1.6, 0], [-6, 5, -10], 70), set: (m) => { sky.material = m; }, gain: 3 }; },
  rain() {
    const g = quads(26000, (i, base, corner, r4, idx) => { const x = rnd() * 36 - 18, y = rnd() * 17, z = rnd() * 36 - 18, r = rnd(); for (let k = 0; k < 4; k++) { base.set([x, y, z], i * 12 + k * 3); corner.set([k % 2 ? 1 : -1, k < 2 ? 0 : 1], i * 8 + k * 2); r4[i * 4 + k] = r; } idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6); });
    const scene = new THREE.Scene(), root = new THREE.Group(); root.position.set(...STREET); scene.add(root); scene.background = new THREE.Color(0x04060b);
    const rain = new THREE.Mesh(g); rain.frustumCulled = false; root.add(rain);
    return { scene, camera: look([8.6, 1.62, 2.3], [-3.5, 3.0, -6.5], 58), set: (m) => { rain.material = m; }, gain: 6 };
  },
  splashes() {
    const g = quads(5000, (i, _pos, corner, r4, idx) => { const r = rnd(); for (let k = 0; k < 4; k++) { corner.set([k % 2 ? 1 : -1, k < 2 ? -1 : 1], i * 8 + k * 2); r4[i * 4 + k] = r; } idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1], i * 6); });
    const scene = new THREE.Scene(), root = new THREE.Group(); root.position.set(...STREET); scene.add(root); scene.background = new THREE.Color(0x04060b);
    const sp = new THREE.Mesh(g); sp.frustumCulled = false; root.add(sp);
    return { scene, camera: look([3, 2.2, 4], [0, 0, -1], 58), set: (m) => { sp.material = m; }, gain: 4 };
  },
  background() { const rig = { scene: new THREE.Scene(), camera: look([0, 1.6, 0], [-6, 3, -10], 70), set: (node) => { rig.scene = new THREE.Scene(); rig.scene.backgroundNode = node; } }; return rig; },
  mist() { const scene = new THREE.Scene(); scene.background = new THREE.Color(0x04060b); const s = new THREE.Sprite(); s.position.set(STREET[0], 2, STREET[2]); s.scale.setScalar(5); scene.add(s); return { scene, camera: look([0, 2, 6], [0, 2, 0]), set: (m) => { s.material = m; } }; },
};

// ---------- pictures ----------
const atlas = document.getElementById('atlas'), actx = atlas.getContext('2d'); let rows = 0;
async function shoot(rig, material) {
  rig.set(material); renderer.setRenderTarget(target);
  for (let i = 0; i < 3; i++) renderer.render(rig.scene, rig.camera);
  const px = await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H); renderer.setRenderTarget(null); return new Uint8ClampedArray(px.buffer, px.byteOffset, W * H * 4).slice();
}
function compare(a, b) { let worst = 0, sum = 0, over = 0, mean = 0, lo = 255, hi = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(a[i + c] - b[i + c]); if (d > worst) worst = d; sum += d; if (d > 2) over++; mean += a[i + c]; lo = Math.min(lo, a[i + c]); hi = Math.max(hi, a[i + c]); } const n = a.length / 4 * 3; return { worst, mean: +(sum / n).toFixed(4), over2: over, level: +(mean / n).toFixed(1), range: [lo, hi] }; }
function show(label, a, b, gain = 1) {
  if (rows === 0) { atlas.width = W * 3; atlas.height = (H + 14) * 40; actx.fillStyle = '#111'; actx.fillRect(0, 0, atlas.width, atlas.height); }
  const y = rows * (H + 14) + 14, flip = (src, f) => { const img = actx.createImageData(W, H); for (let r = 0; r < H; r++) for (let x = 0; x < W * 4; x++) { const i = (GL ? H - 1 - r : r) * W * 4 + x; img.data[r * W * 4 + x] = x % 4 === 3 ? 255 : f(i); } return img; };
  actx.putImageData(flip(a, (i) => a[i] * gain), 0, y); actx.putImageData(flip(b, (i) => b[i] * gain), W, y); actx.putImageData(flip(a, (i) => Math.abs(a[i] - b[i]) * 32), W * 2, y);
  actx.fillStyle = '#ddd'; actx.font = '11px monospace'; actx.fillText(`${label}: through the table | written directly | difference x32${gain > 1 ? `  (shown x${gain})` : ''}`, 4, y - 3); rows++;
}

/** three's own TSL with the few names that are ours: what a surface written directly for three is written against. `discard` is three's Discard in a function, as a program for three writes it. */
const directT = (more) => ({ ...TSL, mirror: () => TSL.vec4(0), discard: (test, otherwise = 1) => TSL.Fn(() => { TSL.Discard(test); return TSL.float(otherwise); })(), sceneColor: null, bloom: null, ...more });

const rigs = {};
const api = {
  backend,
  errors: () => errors.splice(0),
  /** The names of the street's surfaces. */
  names() { return Object.keys(surfaces(kit.exports, THREE, { noiseTex, markTex, atlasTex, lights, lamps }).surfaces); },
  /** One surface, through the table and written directly, drawn and compared. */
  async surface(name, mode = 'constant', spoil = false, time = 12.34) {
    mirrorMode = mode;
    const env = { noiseTex, markTex, atlasTex, lights, lamps };
    const K = surfaces(kit.exports, THREE, env), k = K.surfaces[name];
    if (k.type === 'post') return api.post(name, time);
    const rig = rigs[k.on + mode] ??= RIGS[k.on](); rigNow = rig;
    const D = surfaces(directT({ mirror: (o) => mirror(o.y, o.resolution, o.distort ?? null) }), THREE, env), d = D.surfaces[name];
    if (k.type === 'background') {
      // A sky made by code: one table, used as a background, which may hold no mirror and nothing of the post chain.
      const table = plain(kit.encode(k.nodes.backgroundNode, ctx)), why = checkTable(table, LIMITS, liveIds, 'background'); if (why !== null) throw new Error(`${name} refused: ${why}`);
      const a = await shoot(rig, buildNode(table, alive, 'background')), b = await shoot(rig, d.nodes.backgroundNode);
      show(name, a, b); return { name, sizes: { background: { entries: table.length, cost: tableCost(table), depth: depthOf(table), textures: 0 } }, ...compare(a, b) };
    }
    const { item, sizes } = cross(name, k);
    // The control: one constant of the colour's table changed must show in the picture, or the comparison sees nothing.
    if (spoil) { const e = item.nodes.colorNode.find((x) => x.o === 'const' && x.v[0] !== 0); e.v[0] *= 0.8; }
    K.now.value = time; D.now.value = time; syncUniforms();
    const t0 = performance.now(), built = buildMaterial(plain(item), alive), a = await shoot(rig, built), b = await shoot(rig, direct(d));
    const out = { name, sizes, ...compare(a, b), ms: Math.round(performance.now() - t0) };
    show(`${name}${k.on === 'ground' ? ` (mirror: ${mode})` : ''}`, a, b, rig.gain); return out;
  },
  /** The post chain: the scene's colour, bloom, vignette and grain as a 'post' table, against the same written with three's pass and bloom. */
  async post(name, time) {
    const env = { noiseTex, markTex, atlasTex, lights, lamps }, rig = rigs.post ??= RIGS.shape();
    const K0 = surfaces(kit.exports, THREE, env); K0.now.value = time; { const S0 = surfaces(directT({}), THREE, env).surfaces; rig.set(direct(S0['finish concrete'])); rig.parts[0].material = direct(S0.neon); }
    const run = async (make) => {
      const pipeline = new THREE.RenderPipeline(renderer), scenePass = TSL.pass(rig.scene, rig.camera); passNow = scenePass.getTextureNode('output');
      const node = make(); pipeline.outputColorTransform = false;
      pipeline.outputNode = TSL.workingToColorSpace(TSL.toneMapping(THREE.ACESFilmicToneMapping, TSL.float(1), TSL.vec4(node.rgb, 1)), THREE.SRGBColorSpace);
      const flat = new THREE.RenderTarget(W, H); renderer.setRenderTarget(flat); for (let i = 0; i < 3; i++) pipeline.render();
      const px = await renderer.readRenderTargetPixelsAsync(flat, 0, 0, W, H); renderer.setRenderTarget(null); pipeline.dispose(); flat.dispose(); return new Uint8ClampedArray(px.buffer, px.byteOffset, W * H * 4).slice();
    };
    let sizes;
    const a = await run(() => { const k = K0.surfaces[name]; const table = plain(kit.encode(k.nodes.output, ctx)); const why = checkTable(table, LIMITS, liveIds, 'post'); if (why !== null) throw new Error(`post refused: ${why}`); if (checkTable(table, LIMITS, liveIds, 'surface') === null) throw new Error('a post table passed as a surface'); sizes = { output: { entries: table.length, cost: tableCost(table), depth: depthOf(table), textures: 0 } }; syncUniforms(); return buildNode(table, alive, 'post'); });
    const b = await run(() => { const D = surfaces(directT({ sceneColor: passNow, bloom: threeBloom }), THREE, env); D.now.value = time; return D.surfaces[name].nodes.output; });
    show(name, a, b); return { name, sizes, ...compare(a, b) };
  },
  /** The first draw of a material made from a table written to be as bad as a table can be. */
  async measure(kind, n, extra = {}) {
    // A number of this run's own in every table, so that no shader is one the driver compiled before and kept: what is timed is a compile.
    const salt = Math.random() * 0.001, table = worst(kind, n, salt), depth = depthOf(table), cost = tableCost(table);   // not held against checkTable: this measures what three does with a table, also past what the wall lets through
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 10); camera.position.z = 1; camera.updateMatrixWorld(true);
    const t0 = performance.now();
    let material; try { material = buildMaterial({ k: 'mat', id: 1, name: kind, type: extra.type ?? 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: extra.all ? Object.fromEntries(['colorNode', 'opacityNode', 'roughnessNode', 'metalnessNode', 'emissiveNode', 'normalNode', 'positionNode'].map((slot, i) => [slot, plain(worst(kind, n, salt + i * 0.013))])) : { [extra.slot ?? 'colorNode']: plain(table) } }, alive); } catch (e) { return { kind, n, threw: String(e).slice(0, 200) }; }
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4, 1, 1), material); scene.add(mesh);
    const buildMs = performance.now() - t0, t1 = performance.now(); let threw = null;
    renderer.setRenderTarget(big);
    try { renderer.render(scene, camera); } catch (e) { threw = String(e).slice(0, 200); }
    const callMs = performance.now() - t1;
    await renderer.readRenderTargetPixelsAsync(big, 0, 0, 1, 1); const firstMs = performance.now() - t1;
    const t2 = performance.now(); for (let i = 0; i < 5; i++) renderer.render(scene, camera); const px = await renderer.readRenderTargetPixelsAsync(big, 900, 200, 1, 1); const frameMs = (performance.now() - t2) / 5;
    renderer.setRenderTarget(null); material.dispose(); mesh.geometry.dispose();
    // A chain of sines can be computed here too: what the pixel read back must hold, from where it lies on the plane.
    let expected = null;
    if (kind === 'chain' && !extra.all) { const d = new THREE.Vector3((900.5 / 1280) * 2 - 1, 0, 0.5).unproject(camera).sub(camera.position).normalize(); let v = Math.fround(camera.position.x + d.x * (-camera.position.z / d.z) + salt); for (let i = 0; i < n; i++) v = Math.sin(v); expected = Math.round((v - Math.floor(v)) * 255); }
    return { kind, n, entries: table.length, cost, depth, within: checkTable(table, LIMITS, liveIds, 'surface'), buildMs: +buildMs.toFixed(1), callMs: +callMs.toFixed(1), firstMs: +firstMs.toFixed(1), frameMs: +frameMs.toFixed(2), pixel: Array.from(px.slice(0, 3)), expected, threw, errors: errors.splice(0).map((e) => e.slice(0, 160)) };
  },
  /** The shader three writes for one of the bad tables, for whoever needs to read it. */
  async shader(kind, n) {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 10), material = buildMaterial({ k: 'mat', id: 1, name: kind, type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: { colorNode: worst(kind, n) } }, alive);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), material); scene.add(mesh);
    return (await renderer.debug.getShaderAsync(scene, camera, mesh)).fragmentShader;
  },
  /** The wall's own checks: the three lists of names are one, and checkTable refuses what it must without throwing. */
  check() {
    const out = { failures: [] }, bad = (text) => out.failures.push(text);
    // 1. Every name the kit can write is an operation, every operation can be built, and the kit can write every operation.
    const t = kit.exports, seen = new Set(), x = t.positionWorld, tx = t.texture(noiseTex), u = t.uniform(1), ua = t.uniformArray([1, 2, 3]);
    const tries = [[], [x], [x, x], [x, x, x], [x, x, x, x], [x, x, x, x, x], [tx], [noiseTex], [noiseTex, x, 1], [1], ['aName', 'vec3'], [[1, 2]], [0x112233], [x, 2], [(a) => a[0]]];
    const note = (v) => { if (typeof v === 'function') { try { v = v(x); } catch { return; } } if (kit.isNode(v)) for (const e of kit.encode(v, ctx)) seen.add(e.o); };
    for (const name of Object.keys(t)) { const v = t[name]; if (kit.isNode(v)) note(v); else for (const a of tries) { try { note(v(...a)); } catch { /* not what this one takes */ } } }
    note(ua.element(1)); note(ua.element(x.x)); note(u); note(t.mirror({ distort: x.xy })); note(t.bloom(t.sceneColor, 1, 0.5, 1)); note(x.xzy); note(t.vec3(x.x, 1, 2)); note(t.mx_fractal_noise_float(x, 4)); note(t.float(x)); note(t.bool(true)); note(t.int(2));
    for (const o of seen) if (!Object.hasOwn(OPS, o)) bad(`the kit writes \`${o}\`, which is not in OPS`);
    for (const o of Object.keys(OPS)) { if (!BUILDABLE.includes(o)) bad(`OPS has \`${o}\`, which nodes.ts cannot build`); if (!seen.has(o)) bad(`OPS has \`${o}\`, which the kit never wrote here`); }
    for (const o of BUILDABLE) if (!Object.hasOwn(OPS, o)) bad(`nodes.ts builds \`${o}\`, which is not in OPS`);
    out.operations = Object.keys(OPS).length; out.exports = Object.keys(t).length;
    // 2. What must be refused, and that nothing thrown at checkTable makes it throw.
    const L = { nodes: 64, nodeCost: 100 }, L2 = { nodes: 1000, nodeCost: 100000 }, live = (kind, id) => id === 1, ok = [{ o: 'positionWorld' }, { o: 'swizzle', a: [0], s: 'xz' }, { o: 'texture', a: [1], r: 1 }];
    const deep = []; { let d = deep; for (let i = 0; i < 20000; i++) { const n = []; d.push(n); d = n; } }
    const cyc = [{ o: 'positionWorld' }]; cyc.push(cyc);
    const hostile = { 'not an array': { length: 3 }, 'null': null, 'a number': 7, 'a string': 'positionWorld', 'empty': [], 'too long': Array.from({ length: 65 }, () => ({ o: 'time' })), 'a huge sparse array': new Array(4e9),
      'an entry that is null': [null], 'an entry that is an array': [[]], 'an entry that is a number': [3], 'nested 20,000 deep': deep, 'itself inside itself': cyc, 'o missing': [{}], 'o a number': [{ o: 3 }], 'o unknown': [{ o: 'Loop' }],
      'o from the prototype': [{ o: 'constructor' }], 'o __proto__': [{ o: '__proto__' }], 'o toString': [{ o: 'toString' }], 'o hasOwnProperty': [{ o: 'hasOwnProperty' }], 'o very long': [{ o: 'x'.repeat(1e6) }], 'an extra field': [{ o: 'time', code: 'fn x() {}' }],
      'reads itself': [{ o: 'sin', a: [0] }], 'reads later': [{ o: 'time' }, { o: 'sin', a: [2] }, { o: 'time' }], 'reads a negative place': [{ o: 'time' }, { o: 'sin', a: [-1] }], 'reads a fraction': [{ o: 'time' }, { o: 'time' }, { o: 'sin', a: [0.5] }], 'reads NaN': [{ o: 'time' }, { o: 'sin', a: [NaN] }], 'reads a string': [{ o: 'time' }, { o: 'sin', a: ['0'] }],
      'a not an array': [{ o: 'time' }, { o: 'sin', a: { 0: 0, length: 1 } }], 'too few inputs': [{ o: 'time' }, { o: 'add', a: [0] }], 'too many inputs': [{ o: 'time' }, { o: 'sin', a: [0, 0] }], 'a million inputs': [{ o: 'time' }, { o: 'sin', a: new Array(1e6).fill(0) }],
      'a constant that is NaN': [{ o: 'const', v: [NaN] }], 'a constant that is Infinity': [{ o: 'const', v: [Infinity] }], 'a constant that is a string': [{ o: 'const', v: ['1'] }], 'a constant with two numbers': [{ o: 'const', v: [1, 2] }], 'a constant with none': [{ o: 'const' }], 'numbers where none are taken': [{ o: 'time', v: [1] }],
      'nine octaves': [{ o: 'positionWorld' }, { o: 'const', v: [2] }, { o: 'mx_fractal_noise_float', a: [0, 1, 1], v: [9] }], 'uv 4': [{ o: 'uv', v: [4] }], 'element 64': [{ o: 'element', v: [64], r: 1 }],
      'a swizzle that is not one': [{ o: 'positionWorld' }, { o: 'swizzle', a: [0], s: 'constructor' }], 'a swizzle of five': [{ o: 'positionWorld' }, { o: 'swizzle', a: [0], s: 'xyzwx' }], 'a swizzle with a newline': [{ o: 'positionWorld' }, { o: 'swizzle', a: [0], s: 'xy\n' }], 'no swizzle': [{ o: 'positionWorld' }, { o: 'swizzle', a: [0] }],
      'an attribute named as code': [{ o: 'attribute', v: [3], s: 'a; discard' }], 'an attribute with a long name': [{ o: 'attribute', v: [3], s: 'a'.repeat(33) }], 'a name where none is taken': [{ o: 'time', s: 'x' }],
      'a texture that is not there': [{ o: 'texture', r: 2 }], 'a texture with no id': [{ o: 'texture' }], 'a texture id 0': [{ o: 'texture', r: 0 }], 'a texture id that is a fraction': [{ o: 'texture', r: 1.5 }], 'a texture id that is a string': [{ o: 'texture', r: '1' }], 'an id where none is taken': [{ o: 'time', r: 1 }],
      'sceneColor in a surface': [{ o: 'sceneColor' }], 'bloom in a surface': [{ o: 'time' }, { o: 'bloom', a: [0], v: [1, 1, 1] }], 'too dear': Array.from({ length: 13 }, () => ({ o: 'texture', r: 1 })), 'too dear by octaves': [{ o: 'positionWorld' }, { o: 'const', v: [2] }, { o: 'mx_fractal_noise_float', a: [0, 1, 1], v: [3] }],
      'nine varyings': [{ o: 'time' }, ...Array.from({ length: 9 }, () => ({ o: 'varying', a: [0] }))], 'a chain of 600': [{ o: 'time' }, ...Array.from({ length: 600 }, (_, i) => ({ o: 'sin', a: [i] }))] };
    for (const [what, table] of Object.entries(hostile)) { let r; try { r = checkTable(table, what === 'a chain of 600' ? L2 : L, live, 'surface'); } catch (e) { bad(`checkTable THREW on ${what}: ${e}`); continue; } if (r === null) bad(`checkTable passed ${what}`); }
    out.refused = Object.keys(hostile).length;
    if (checkTable(ok, L, live, 'surface') !== null) bad(`checkTable refused a good table: ${checkTable(ok, L, live, 'surface')}`);
    if (checkTable([{ o: 'mirror', v: [0, 1] }], L, live, 'post') === null) bad('mirror passed in a post table');
    if (checkTable([{ o: 'sceneColor' }], L, live, 'post') !== null) bad('sceneColor refused in a post table');
    if (tableTextures([{ o: 'texture', r: 5 }, { o: 'texture', r: 5 }, { o: 'texture', r: 9 }, { o: 'element', v: [0], r: 7 }]).join() !== '5,9') bad('tableTextures is wrong');
    // 2b. A material of every type, with every switch and number the wire has for it.
    const one = [{ o: 'const3', v: [1, 0.5, 0.25] }];
    for (const type of Object.keys(MAT_NUMBERS)) {
      const item = { k: 'mat', id: 1, name: type, type, num: Object.fromEntries(Object.entries(MAT_NUMBERS[type]).map(([key, [low, high]]) => [key, key === 'ior' ? 1.5 : (low + Math.min(high, 1)) / 2])), colors: Object.fromEntries(MAT_COLORS[type].map((key) => [key, [0.25, 0.5, 0.75]])),
        flags: MAT.TRANSPARENT | MAT.SIDE_DOUBLE | MAT.ADDITIVE | MAT.NO_DEPTH_WRITE | MAT.NO_DEPTH_TEST | MAT.FLAT | MAT.VERTEX_COLORS | MAT.NO_FOG | MAT.NO_SIZE_ATTENUATION, maps: Object.fromEntries(MAT_MAPS[type].map((key) => [key, ctx.tex(noiseTex)])), nodes: Object.fromEntries(MAT_NODES[type].map((key) => [key, one])) };
      try {
        const m = buildMaterial(item, alive), wants = { transparent: true, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, vertexColors: true, fog: false };
        for (const [key, v] of Object.entries(wants)) if (m[key] !== v) bad(`${type}: ${key} is ${m[key]}, expected ${v}`);
        for (const key of Object.keys(item.num)) if (key !== 'normalScale' && m[key] !== item.num[key]) bad(`${type}: ${key} is ${m[key]}, expected ${item.num[key]}`);
        for (const key of MAT_COLORS[type]) if (Math.abs(m[key].g - 0.5) > 1e-6) bad(`${type}: the colour ${key} was not set`);
        for (const key of MAT_MAPS[type]) if (m[key] !== noiseTex) bad(`${type}: the texture ${key} was not set`);
        for (const key of MAT_NODES[type]) if (!m[key]?.isNode) bad(`${type}: ${key} is not a node`);
        if ((type === 'points' || type === 'sprite') && m.sizeAttenuation !== false) bad(`${type}: sizeAttenuation was not switched off`);
      } catch (e) { bad(`${type}: buildMaterial threw: ${e.message}`); }
      try { buildMaterial({ ...item, maps: MAT_MAPS[type].length ? { [MAT_MAPS[type][0]]: 999 } : {}, nodes: { colorNode: [{ o: 'texture', r: 999 }] } }, alive); bad(`${type}: a material that reads a texture that is not there was built`); } catch { /* as it should */ }
    }
    try { buildMaterial({ k: 'mat', id: 1, name: 'x', type: 'constructor', num: {}, colors: {}, flags: 0, maps: {}, nodes: {} }, alive); bad('a material of no type was built'); } catch { /* as it should */ }
    // 3. What the kit must say by name.
    const says = (f, part) => { try { f(); bad(`the kit did not refuse: ${part}`); } catch (e) { if (!String(e.message).includes(part)) bad(`the kit refused with "${e.message}", expected "${part}"`); } };
    says(() => x.toVar(), 'toVar'); says(() => t.mx_fractal_noise_float(x, t.float(3)), 'octaves'); says(() => t.add(x, 'a'), 'add()'); says(() => t.texture({}), 'Texture'); says(() => t.float(NaN), 'finite');
    for (const gone of ['If', 'Loop', 'wgsl', 'wgslFn', 'reflector', 'pass', 'toneMapping', 'code', 'glslFn']) if (gone in t) bad(`the kit exports \`${gone}\``);
    // 4. The table shares what is said twice, and a long chain is encoded without the stack.
    const twice = kit.encode(t.add(x.x.mul(2), x.x.mul(2)), ctx); if (twice.length !== 5) bad(`a value said twice made ${twice.length} entries, expected 5`);
    let c = x.x; for (let i = 0; i < 200000; i++) c = c.sin(); if (kit.encode(c, ctx).length !== 200002) bad('a chain of 200,000 was not encoded whole');
    return out;
  },
};

/** Tables written by hand to be as bad as they can be at a given size. Each ends in a vec3 for a colour. */
function worst(kind, n, salt = 0) {
  const t = [{ o: 'positionWorld' }, { o: 'swizzle', a: [0], s: 'x' }]; let x = 1;
  const push = (e) => t.push(e) - 1, k = (v) => push({ o: 'const', v: [v + salt] });
  x = push({ o: 'add', a: [1, k(0)] });   // the run's own number goes into every kind of table
  if (kind === 'chain') for (let i = 0; i < n; i++) x = push({ o: 'sin', a: [x] });                                   // each read once: one expression nested n deep, if nothing is done
  else if (kind === 'opchain') { const c = k(0.001); for (let i = 0; i < n; i++) x = push({ o: 'add', a: [x, c] }); }
  else if (kind === 'diamond') { const half = k(0.5); for (let i = 0; i < n; i++) { const m = push({ o: 'mul', a: [x, half] }); x = push({ o: 'add', a: [x, m] }); } }
  else if (kind === 'square') for (let i = 0; i < n; i++) x = push({ o: 'mul', a: [x, x] });                           // each reads the one before twice: 2^n if anything walks it as a tree
  else if (kind === 'fan') { let s = x; for (let i = 0; i < n; i++) { const m = push({ o: 'mul', a: [1, k(i + 1.5)] }); s = push({ o: 'add', a: [s, push({ o: 'sin', a: [m] })] }); } x = s; }
  else if (kind === 'select') { const zero = k(0); for (let i = 0; i < n; i++) { const c = push({ o: 'greaterThan', a: [x, zero] }); x = push({ o: 'select', a: [c, push({ o: 'sin', a: [x] }), push({ o: 'cos', a: [x] })] }); } }
  else if (kind === 'texture') { const p = push({ o: 'swizzle', a: [0], s: 'xy' }); let s = x; for (let i = 0; i < n; i++) { const uv = push({ o: 'mul', a: [p, k(i * 0.37 + 0.1)] }); s = push({ o: 'add', a: [s, push({ o: 'swizzle', a: [push({ o: 'texture', a: [uv], r: ctx.tex(noiseTex) })], s: 'r' })] }); } x = s; }
  else if (kind === 'varying') { let s = x; for (let i = 0; i < n; i++) { const m = push({ o: 'mul', a: [1, k(i + 1.5)] }); s = push({ o: 'add', a: [s, push({ o: 'varying', a: [push({ o: 'sin', a: [m] })] })] }); } x = s; }
  else if (['hash', 'mx_noise_float', 'mx_worley_noise_float', 'pow', 'normalize'].includes(kind)) { let s = x; for (let i = 0; i < n; i++) { const p = push({ o: 'mul', a: [0, k(i * 0.37 + 1.1)] }); const v = kind === 'pow' ? push({ o: 'pow', a: [p, k(1.3 + i * 0.01)] }) : push({ o: kind, a: [kind === 'hash' ? push({ o: 'swizzle', a: [p], s: 'x' }) : p] }); s = push({ o: 'add', a: [s, kind === 'hash' || kind.startsWith('mx') ? v : push({ o: 'swizzle', a: [v], s: 'x' })] }); } x = s; }
  else if (kind.startsWith('fractal')) { const oct = +kind.slice(7), two = k(2), half = k(0.5); let s = x; for (let i = 0; i < n; i++) { const p = push({ o: 'mul', a: [0, k(i * 0.37 + 1.1)] }); s = push({ o: 'add', a: [s, push({ o: 'mx_fractal_noise_float', a: [p, two, half], v: [oct] })] }); } x = s; }
  else throw new Error(`no such kind: ${kind}`);
  push({ o: 'vec3', a: [push({ o: 'fract', a: [x] })] }); return t;
}

function depthOf(table) { const d = new Array(table.length).fill(0); let most = 0; table.forEach((e, i) => { if (e.a && e.a.length) d[i] = 1 + Math.max(...e.a.map((at) => d[at])); most = Math.max(most, d[i]); }); return most; }

window.api = api;
document.getElementById('log').textContent = `ready: ${backend}`;
