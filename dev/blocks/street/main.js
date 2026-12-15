// The rainy street corner: the program of the dev world's first home block.
//
// It runs as every program does: in a worker behind a wall, with three.js beside it and no renderer,
// and what it builds crosses to the visitor's page as data. Whatever needs a renderer is asked of the
// page:
//
// - the scene is `scene` of 'mv': what is added to it is mirrored. `flush()` after each stage of the
//   modelling sends what is there, so the page gets ready piece by piece. A line of progress is logged
//   at each stage, for the author's tools: a few lines, since the page takes at most twenty a second;
// - the environment map is a small scene of bright cards handed to `world.set`, which the page
//   photographs and blurs;
// - tone mapping, exposure and the last colour of the picture are settings of `world.set`. The last
//   colour is a node made of `sceneColor`, `bloom` and `screenUV`; the page does the tone mapping and
//   the screen's colour space after it;
// - the wet road's reflection is `mirror`, which the page carries out;
// - the time of the weather is a uniform set in `frame` from the page's clock;
// - the rain's sound is samples handed to `audio`, played by the page while the visitor is inside. A
//   program has no filters to ask for, so the two behind the noise are worked into the samples here.
//
// No camera, no warming up, no resizing, no document: those are the page's.
//
// THE FRAME. A program's frame is the block's box itself: metres, +Y up, the origin in the middle of
// the floor, the axes the world's. The page turns nothing. The street is 24 m long and the home
// block's box is 19 m along x and 24 m along z, with the street's east end, where its entry is, in
// the box's south wall (+Z). So the street turns itself, by three quarter turns to the left (seen
// from above), which is the number outside.js has as `TURNS`. Everything hangs
// under `root`, which is turned and placed, and every surface that computes from a place or a
// direction takes it through `own`, which turns it back into the street's own frame. That frame is
// the one scene.js is written in, and the rain's volume and the road markings here: its origin is the
// middle of the main street.
import * as THREE from 'three';
import { texture, uniform, uniformArray, attribute, positionWorld, normalWorld, cameraPosition, float, vec2, vec3, mix, smoothstep, clamp, fract, floor, sin, abs, length, normalize, cross, dot, max, pow, mod, step, hash, uv, varying, mirror, triplanarTexture, screenUV, positionViewDirection, normalView, sceneColor, bloom } from 'three/tsl';
import { scene, world, flush, audio } from 'mv';
import { buildScene } from './scene.js';

// The outside of the block, for people who have not stepped in: one mesh, drawn in the same frame.
export { outside } from './outside.js';

/** Where the street's own origin (the middle of the main street) lies from the mouth of the alley, which is what stands in the middle of the box's floor. In the street's own directions. */
const STREET = [1, 0, 4.5];

/** How the street is turned in the box about +Y, in radians: three quarter turns to the left as seen from above. */
const TURN = (3 * Math.PI) / 2;

/** A place or a direction of the street's own frame, in the box's directions: (x, y, z) becomes (-z, y, x). Plain numbers. */
const boxed = ([x, y, z]) => [-z, y, x];

/** The other way, for nodes: a place or a direction of the box's frame, in the street's own directions. The one place the turn is written for shaders. */
const own = (v) => vec3(v.z, v.y, v.x.negate());

/** The time of the weather, in seconds. `frame` sets it, so the rain falls by the page's clock. */
const now = uniform(0);

/** The rain's sound once it is playing, how loud it is now and how loud it is to become. */
let voice = null, loud = 0, rainSound = null;
const LOUD = 0.16;

/**
 * Builds the street. `block.size` is not read: the street has one size, and the box of the dev
 * world's home block is made to fit it (19 x 22 x 24 m). At the block's host, where the program runs as
 * its host half, nothing is built: the street shares nothing between its visitors, and a host has no canvas.
 */
export async function init() {
  if (world.isHost) return;
  scene.background = new THREE.Color(0x04060b); scene.fog = new THREE.FogExp2(0x070a11, 0.011);
  const root = new THREE.Group(); root.name = 'street'; root.position.set(...boxed(STREET)); root.rotation.y = TURN; scene.add(root);
  // A point, a surface's direction and the eye in the street's own frame, the one scene.js's numbers are in.
  const at = own(positionWorld).sub(vec3(...STREET)), eyeAt = own(cameraPosition).sub(vec3(...STREET)), facing = own(normalWorld);

  // ---------- the picture's last colour ----------
  // Said first, so that whatever the page shows of the street while it is being made is already graded.
  // ACES at exposure 1; the page does the tone mapping and the colour space after this node.
  const vig = smoothstep(1.05, 0.35, length(screenUV.sub(0.5)).mul(1.25));
  const grainN = hash(screenUV.x.mul(1913.7).add(screenUV.y.mul(7919.3)).add(now.mul(60))).sub(0.5).mul(0.012);
  world.set({ toneMapping: 'aces', exposure: 1, post: { output: sceneColor.add(bloom(sceneColor, 0.38, 0.6, 1.1)).mul(vig.mul(0.55).add(0.45)).add(grainN) } });

  // ---------- textures computed in code ----------
  console.log('street: textures');
  function noiseTexture(N = 256) {
    const d = new Uint8Array(N * N * 4), rnd = (i, j, k, s) => { let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177) + s * 911; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
    const vn = (x, y, p, s) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), h = (a, b) => rnd(((a % p) + p) % p, ((b % p) + p) % p, p, s); return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v; };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 4; c++) { let a = 0, amp = 0.5, f = c === 3 ? 32 : 4; for (let o = 0; o < 5; o++) { a += vn(x / N * f, y / N * f, f, c * 17 + o) * amp; f *= 2; amp *= 0.5; } d[(y * N + x) * 4 + c] = Math.max(0, Math.min(255, a * 270)); }
    const tx = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.magFilter = THREE.LinearFilter; tx.minFilter = THREE.LinearMipmapLinearFilter; tx.generateMipmaps = true; tx.needsUpdate = true; return tx;
  }
  const noiseTex = noiseTexture(256);
  function markingsTexture() {
    const S = 2048, c = new OffscreenCanvas(S, S); const g = c.getContext('2d'), m = (v) => (v + 20) / 40 * S; g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.fillStyle = '#fff';
    const R = (x0, z0, x1, z1) => g.fillRect(m(x0), m(z0), m(x1) - m(x0), m(z1) - m(z0));
    R(-20, -2.72, -2.4, -2.6); R(2.4, -2.72, 20, -2.6); R(-20, 2.6, 20, 2.72);
    for (let x = -20; x < 20; x += 3) if (x < 2.5 || x > 7) R(x, -0.06, x + 1.6, 0.06);
    for (let z = -2.4; z < 2.5; z += 0.9) R(3.4, z, 6.4, z + 0.45);            // zebra across the main street
    for (let x = -1.5; x < 1.6; x += 0.9) R(x, -4.9, x + 0.45, -3.3);         // zebra across the alley mouth
    R(-1.6, -6.0, 1.6, -5.7);                                                   // stop line
    g.save(); g.translate(m(0), m(-7.6)); g.scale(1, 1.9); g.font = '900 62px "Noto Sans CJK JP",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('止まれ', 0, 0, 150); g.restore();
    g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 26000; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.7})`; const r = Math.random() * 5; g.fillRect(Math.random() * S, Math.random() * S, r * 2, r); }
    const tx = new THREE.CanvasTexture(c); tx.flipY = false; tx.anisotropy = 8; return tx;
  }
  const markTex = markingsTexture();

  // ---------- geometry from the kernel ----------
  console.log('street: modelling');
  const S = await buildScene();
  console.log('street: surfaces');
  const atlasTex = new THREE.CanvasTexture(S.atlas); atlasTex.colorSpace = THREE.SRGBColorSpace; atlasTex.anisotropy = 8;

  // ---------- finishes ----------
  const tri = (scale) => triplanarTexture(texture(noiseTex), null, null, float(scale), at, facing);
  const upFacing = smoothstep(0.35, 0.9, normalWorld.y);
  function finish({ rough = 0.7, metal = 0, grime = 0.5, scale = 0.35, streak = 0.5, wet = 0.45, pattern = null, side = THREE.FrontSide, phys = null, env = 1 }) {
    const m = phys ? new THREE.MeshPhysicalMaterial({ vertexColors: true, side, ...phys }) : new THREE.MeshStandardMaterial({ vertexColors: true, side });
    const n1 = tri(scale), n2 = tri(scale * 9.1);
    const vert = float(1).sub(abs(normalWorld.y));
    const st = texture(noiseTex, vec2(at.x.add(at.z).mul(0.9), at.y.mul(0.035))).g;   // rain streaks running down walls
    const streaks = smoothstep(0.45, 0.8, st).mul(vert).mul(streak);
    const dirt = n1.r.mul(0.65).add(n2.g.mul(0.35));
    let shade = float(1).sub(smoothstep(0.25, 0.85, dirt).mul(grime)).mul(float(1).sub(streaks.mul(0.55)));
    let r = float(rough).add(n2.b.sub(0.5).mul(0.25)).sub(upFacing.mul(wet)).sub(streaks.mul(0.35));
    if (pattern) { const [tw, th, plane] = pattern; const pu = plane === 'xz' ? at.xz : vec2(at.x.add(at.z), at.y); const row = floor(pu.y.div(th)); const q = vec2(pu.x.div(tw).add(row.mul(0.5)), pu.y.div(th)); const f = fract(q), id = floor(q); const grout = max(smoothstep(0.93, 0.98, f.x), smoothstep(0.88, 0.96, f.y)); shade = shade.mul(mix(float(0.82).add(hash(id.x.mul(17.3).add(id.y.mul(113.1))).mul(0.3)), float(0.45), grout)); r = r.add(grout.mul(0.35)); }
    m.colorNode = vec3(shade); m.roughnessNode = clamp(r, 0.04, 1); m.metalnessNode = float(metal); m.envMapIntensity = env;
    return m;
  }
  const emit = (k) => { const m = new THREE.MeshBasicMaterial({ vertexColors: false }); m.colorNode = attribute('color', 'vec3').mul(k); return m; };
  const emitTex = new THREE.MeshBasicMaterial({ vertexColors: false }); emitTex.colorNode = texture(atlasTex, uv()).rgb.mul(attribute('color', 'vec3')).mul(2.2);
  const lanternMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }); lanternMat.emissiveNode = attribute('color', 'vec3').mul(float(0.55).mul(float(0.55).add(sin(at.y.mul(95)).mul(0.25))));
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x8fa6b0, transparent: true, opacity: 0.16, roughness: 0.04, metalness: 0.0, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 2.5 });
  const M = {
    concrete: finish({ rough: 0.85, grime: 0.55, streak: 0.8 }), tile: finish({ rough: 0.38, grime: 0.45, streak: 0.6, pattern: [0.24, 0.07, 'wall'] }), paver: finish({ rough: 0.7, grime: 0.5, wet: 0.55, pattern: [0.3, 0.3, 'xz'] }),
    metal: finish({ rough: 0.45, metal: 0.35, grime: 0.45, scale: 0.8, streak: 0.9 }), steel: finish({ rough: 0.3, metal: 0.9, grime: 0.3, scale: 1.5 }), paint: finish({ rough: 0.25, metal: 0.1, grime: 0.3, scale: 1.2, streak: 0.4, phys: { clearcoat: 1, clearcoatRoughness: 0.08 } }),
    plastic: finish({ rough: 0.4, grime: 0.35, scale: 1.2 }), dark: finish({ rough: 0.55, grime: 0.2, scale: 2 }), wood: finish({ rough: 0.6, grime: 0.5, scale: 2.5, streak: 0.3 }), rooftile: finish({ rough: 0.3, metal: 0.2, grime: 0.3, side: THREE.DoubleSide }),
    cloth: finish({ rough: 0.95, grime: 0.3, wet: 0, scale: 3, side: THREE.DoubleSide }), leaf: finish({ rough: 0.35, grime: 0.3, wet: 0.2, scale: 4, side: THREE.DoubleSide }), pot: finish({ rough: 0.5, grime: 0.5, scale: 3 }),
    bag: finish({ rough: 0.3, grime: 0.15, scale: 5, wet: 0.2 }), bottle: finish({ rough: 0.1, grime: 0.1, phys: { clearcoat: 1 } }), manhole: finish({ rough: 0.4, metal: 0.8, grime: 0.6, scale: 3 }), mirror: finish({ rough: 0.03, metal: 1, grime: 0.05, wet: 0 }),
    room: finish({ rough: 0.6, grime: 0.05, wet: 0, streak: 0 }), glass, emit: emit(1), neon: emit(5), emitTex, lantern: lanternMat,
  };
  const built = new THREE.Group(); root.add(built);
  for (const [name, b] of Object.entries(S.buffers)) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(b.position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(b.normal, 3)); g.setAttribute('color', new THREE.BufferAttribute(b.color, 3)); g.setAttribute('uv', new THREE.BufferAttribute(b.uv, 2)); g.setIndex(new THREE.BufferAttribute(b.index, 1));
    const mesh = new THREE.Mesh(g, M[name] || M.concrete); mesh.name = name; const lit = !['emit', 'neon', 'emitTex', 'glass'].includes(name); mesh.castShadow = lit && name !== 'room'; mesh.receiveShadow = lit; if (name === 'glass') mesh.renderOrder = 5; built.add(mesh);
  }
  flush();

  // ---------- lights ----------
  console.log('street: lights');
  const LK = 0.7; root.add(new THREE.HemisphereLight(0x1c2a44, 0x0a0808, 0.3));
  for (const l of S.lights) { const p = new THREE.PointLight(l.c, l.i * LK, l.d, 1.8); p.position.set(...l.p); root.add(p); }
  S.lamps.forEach((lp) => { const s = new THREE.SpotLight(0xcfe0ff, 170, 22, 1.05, 0.7, 1.7); s.position.set(...lp); s.target.position.set(lp[0], 0, lp[2]); s.castShadow = true; s.shadow.mapSize.set(2048, 2048); s.shadow.bias = -0.0015; s.shadow.camera.near = 0.3; s.shadow.camera.far = 24; root.add(s, s.target); });
  // The environment, made in code: a dark sky with coloured sign panels around. The page photographs
  // it from the origin, in the box's directions, so each card is turned as the street is.
  { const es = new THREE.Scene(); es.background = new THREE.Color(0x05070c); const pm = (c, k) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide });
    const box = (c, k, x, y, z, w, h, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), pm(c, k)); m.position.set(...boxed([x, y, z])); m.rotation.y = ry + TURN; es.add(m); };
    box(0xe6fff0, 6, -8, 1, -9, 10, 2.4, 0); box(0xff5a22, 5, 8, 1, -9, 5, 2, 0); box(0xff2bd6, 6, -10, 2, 2, 3, 1, Math.PI / 2); box(0x35f0ff, 5, 10, 3, 3, 2, 3, -Math.PI / 2); box(0xcfe0ff, 8, 0, 9, 0, 2, 2, 0); box(0xffc030, 4, 3, 4, 10, 1.5, 4, Math.PI); box(0x8a50ff, 4, -4, 5, 10, 1.2, 4, Math.PI); box(0x223044, 1, 0, 14, 0, 60, 60, 0);
    es.add(new THREE.Mesh(new THREE.SphereGeometry(50, 16, 8), new THREE.MeshBasicMaterial({ color: 0x0a1020, side: THREE.BackSide })));
    world.set({ environment: es, environmentIntensity: 0.4, environmentBlur: 0.03 }); }
  flush();

  // ---------- wet ground with planar reflection, puddles and ripples ----------
  console.log('street: road and rain');
  const wp = at.xz;
  const puddleN = texture(noiseTex, wp.mul(0.021)).r.mul(0.7).add(texture(noiseTex, wp.mul(0.083)).g.mul(0.3));
  const gutter = smoothstep(1.9, 2.9, abs(at.z)).mul(0.16);
  const puddle = smoothstep(0.5, 0.56, puddleN.add(gutter));
  // Three layers of rings, each in its own grid of cells. A plain function: the loop runs here, once, and what crosses is the finished expression.
  const ripple = (p) => { let off = vec2(0); for (let L = 0; L < 3; L++) { const s = [2.3, 3.7, 1.4][L], q = p.mul(s).add(L * 17.3), cell = floor(q), f = fract(q).sub(0.5), h = hash(cell.x.mul(127.1).add(cell.y.mul(311.7)).add(L)), ph = fract(now.mul(0.75 + L * 0.2).add(h.mul(7))), c = vec2(hash(cell.x.add(cell.y.mul(57))).sub(0.5), hash(cell.y.add(cell.x.mul(91))).sub(0.5)).mul(0.4), dv = f.sub(c), d = length(dv), rr = ph.mul(0.45), ring = sin(d.sub(rr).mul(70)).mul(smoothstep(0.07, 0.0, abs(d.sub(rr)))).mul(float(1).sub(ph)); off = off.add(normalize(dv.add(1e-4)).mul(ring)); } return off; };
  const grain = texture(noiseTex, wp.mul(1.9)).ba.sub(0.5), grain2 = texture(noiseTex, wp.mul(0.37)).rg.sub(0.5);
  const rip = ripple(wp);
  // The road is a mirror a little above the ground. Where it is read is moved by the asphalt's grain, and in a puddle by the rings.
  const refl = mirror({ y: 0.004, resolution: 0.5, distort: mix(vec2(grain.x.mul(0.012), grain.y.mul(0.07).add(grain2.y.mul(0.05))), rip.mul(0.012), puddle) });
  const ground = new THREE.MeshStandardMaterial();
  const mk = texture(markTex, wp.add(20).div(40)).r;
  const asphalt = mix(vec3(0.028, 0.03, 0.034), vec3(0.06, 0.06, 0.062), texture(noiseTex, wp.mul(2.7)).a).mul(float(0.7).add(grain2.x.mul(0.6)));
  ground.colorNode = mix(mix(asphalt, vec3(0.62, 0.62, 0.58), mk.mul(0.8)), vec3(0.012, 0.014, 0.018), puddle.mul(0.85));
  ground.roughnessNode = mix(float(0.42).add(grain.x.mul(0.3)), float(0.03), puddle);
  ground.metalnessNode = float(0);
  const ndv = clamp(dot(normalView, positionViewDirection), 0, 1), fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 4.0)));
  ground.emissiveNode = refl.rgb.mul(mix(float(0.3), float(0.9), puddle)).mul(fres.mul(0.95).add(0.02));
  const gm = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), ground); gm.name = 'road'; gm.rotation.x = -Math.PI / 2; gm.receiveShadow = true; root.add(gm);
  const skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false }); const up = clamp(normalize(at).y, 0, 1);
  skyMat.colorNode = mix(vec3(0.05, 0.03, 0.05), vec3(0.004, 0.007, 0.016), pow(up, 0.45)).add(texture(noiseTex, at.xz.mul(0.004)).r.mul(0.02));
  const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 12), skyMat); sky.name = 'sky'; sky.renderOrder = -10; root.add(sky);
  flush();

  // ---------- rain, splashes, mist (all moved on the GPU) ----------
  // These meshes hang under `root`, so the places their vertices are moved to are in the street's own
  // frame as they stand; only the eye has to be turned into it (`eyeAt`).
  const top = S.lights.slice().sort((a, b) => b.i - a.i).slice(0, 14).concat(S.lamps.map((p) => ({ p, c: 0xcfe0ff, i: 60 })));
  const uLP = uniformArray(top.map((l) => new THREE.Vector3(...l.p))), uLC = uniformArray(top.map((l) => { const c = new THREE.Color(l.c); return new THREE.Vector3(c.r, c.g, c.b).multiplyScalar(l.i); }));
  const lightSum = (p) => { let s = vec3(0.012, 0.015, 0.02); for (let i = 0; i < top.length; i++) { const d = p.sub(uLP.element(i)); s = s.add(uLC.element(i).div(dot(d, d).add(0.6))); } return s; };
  const RAIN = 26000, HT = 17;
  { const base = new Float32Array(RAIN * 12), corner = new Float32Array(RAIN * 8), rnd = new Float32Array(RAIN * 4), idx = new Uint32Array(RAIN * 6);
    for (let i = 0; i < RAIN; i++) { const x = Math.random() * 36 - 18, y = Math.random() * HT, z = Math.random() * 36 - 18, r = Math.random(); for (let k = 0; k < 4; k++) { base.set([x, y, z], i * 12 + k * 3); corner.set([k % 2 ? 1 : -1, k < 2 ? 0 : 1], i * 8 + k * 2); rnd[i * 4 + k] = r; } idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(base, 3)); g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2)); g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 1)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const aB = attribute('position', 'vec3'), aC = attribute('aCorner', 'vec2'), aR = attribute('aRnd', 'float');
    const y = mod(aB.y.sub(now.mul(aR.mul(4).add(11))), HT), wind = normalize(vec3(0.07, -1, 0.03));
    const p0 = vec3(aB.x.add(y.mul(-0.07)), y, aB.z.add(y.mul(-0.03))), side = normalize(cross(wind, eyeAt.sub(p0)));
    const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    const dist = length(eyeAt.sub(p0));
    m.positionNode = p0.add(side.mul(aC.x.mul(max(float(0.0028), dist.mul(0.00075))))).sub(wind.mul(aC.y.mul(aR.mul(0.35).add(0.35))));
    m.colorNode = varying(lightSum(p0).mul(smoothstep(0.6, 3.5, dist)).mul(clamp(float(0.004).div(max(float(0.0028), dist.mul(0.00075))), 0.25, 1))).mul(0.075).mul(sin(aC.y.mul(3.14159)).mul(0.7).add(0.3)).mul(float(1).sub(abs(aC.x)).mul(0.6).add(0.4)); m.opacityNode = float(1);
    const rain = new THREE.Mesh(g, m); rain.name = 'rain'; rain.frustumCulled = false; rain.renderOrder = 8; root.add(rain); }
  const SPL = 5000;
  { const pos = new Float32Array(SPL * 12), corner = new Float32Array(SPL * 8), rnd = new Float32Array(SPL * 4), idx = new Uint32Array(SPL * 6);
    for (let i = 0; i < SPL; i++) { const r = Math.random(); for (let k = 0; k < 4; k++) { corner.set([k % 2 ? 1 : -1, k < 2 ? -1 : 1], i * 8 + k * 2); rnd[i * 4 + k] = r; } idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1], i * 6); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2)); g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 1)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const aC = attribute('aCorner', 'vec2'), aR = attribute('aRnd', 'float'), cyc = now.mul(aR.mul(0.8).add(1.6)).add(aR.mul(37)), ph = fract(cyc), id = floor(cyc).add(aR.mul(1000));
    const c = vec2(hash(id).mul(34).sub(17), hash(id.mul(1.37).add(5)).mul(34).sub(17));
    const onRoad = max(step(abs(c.y), 3.0), step(abs(c.x), 1.6).mul(step(c.y, -3.0)));
    const centre = vec3(c.x, mix(float(0.165), float(0.012), onRoad), c.y);
    const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    m.positionNode = centre.add(vec3(aC.x, 0, aC.y).mul(0.09));
    const d = length(aC), ring = smoothstep(0.16, 0.0, abs(d.sub(ph.mul(0.85)))).add(smoothstep(0.25, 0, d).mul(smoothstep(0.3, 0, ph)).mul(2));
    m.colorNode = varying(lightSum(centre)).mul(0.11).mul(ring).mul(float(1).sub(ph)); m.opacityNode = float(1);
    const sp = new THREE.Mesh(g, m); sp.name = 'splashes'; sp.frustumCulled = false; sp.renderOrder = 7; root.add(sp); }
  for (const mi of S.mists) { const m = new THREE.SpriteMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }); const d = length(uv().sub(0.5)).mul(2); const c = new THREE.Color(mi.c);
    const drift = texture(noiseTex, uv().mul(0.35).add(vec2(now.mul(0.012), now.mul(-0.02)))).r;
    m.colorNode = vec3(c.r, c.g, c.b).mul(pow(clamp(float(1).sub(d), 0, 1), 2.2)).mul(mi.a).mul(drift.mul(0.9).add(0.45)); const s = new THREE.Sprite(m); s.name = 'mist'; s.position.set(...mi.p); s.scale.setScalar(mi.s); s.renderOrder = 9; root.add(s); }
  console.log(`street: ready, ${S.audit.parts} parts in ${Object.keys(S.buffers).length} meshes, ${S.audit.triangles} triangles`);
}

/**
 * The rain's sound: three seconds of noise that loops, in stereo. It is white noise mixed with a
 * smoothed copy of itself, put through a high-pass at 900 Hz and a low-pass at 7 kHz. A program has
 * no filters to ask for, so the two (second order, as the browser's own are) are worked into the
 * samples. Each channel goes through them twice and the second round is kept: by then the filters
 * are in the state they will be in whenever the loop comes round, so it does not click.
 */
function rainSamples(rate = 48000) {
  const n = rate * 3, channels = [];
  // One second-order filter's five numbers, as the browser makes them for a quality of 1 dB.
  const biquad = (low, hz) => { const w = 2 * Math.PI * hz / rate, cs = Math.cos(w), al = Math.sin(w) / (2 * Math.pow(10, 1 / 20)), a0 = 1 + al, b1 = low ? 1 - cs : -(1 + cs); return [Math.abs(b1) / 2 / a0, b1 / a0, Math.abs(b1) / 2 / a0, -2 * cs / a0, (1 - al) / a0]; };
  const run = (d, [b0, b1, b2, a1, a2]) => { let x1 = 0, x2 = 0, y1 = 0, y2 = 0; const out = new Float32Array(d.length); for (let round = 0; round < 2; round++) for (let i = 0; i < d.length; i++) { const x = d[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; out[i] = y; } return out; };
  for (let ch = 0; ch < 2; ch++) { const d = new Float32Array(n); let b = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = b * 0.82 + w * 0.18; d[i] = (w * 0.35 + b * 0.9) * (0.8 + 0.2 * Math.sin(i / n * Math.PI * 2 * 3)); } channels.push(run(run(d, biquad(false, 900)), biquad(true, 7000))); }
  return audio.buffer(channels, rate);
}

/** The visitor stepped in: the rain is heard, coming up from nothing. The samples are made the first time. */
export function enter() {
  rainSound ??= rainSamples();
  loud = 0; voice = audio.play(rainSound, { loop: true, gain: 0, rate: 1 });
}

/** Once for each picture while the visitor is inside: the weather's clock, and the sound coming up over half a second or so. Nothing at the host. */
export function frame(f) {
  if (world.isHost) return;
  now.value = f.time;
  if (voice !== null && loud < LOUD) { loud = Math.min(LOUD, loud + (LOUD - loud) * Math.min(1, f.delta / 0.4) + 1e-4); voice.set({ gain: loud }); }
}

/** The visitor stepped out: the page stops every sound by itself, and this says so too. */
export function leave() {
  voice?.stop(); voice = null;
}
