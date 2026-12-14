// The rainy street corner as the program of the home block's interior. STAGE 1.
//
// This is the standalone page's main.js (surfaces, light, weather, post-processing) with everything
// taken out that belongs to a page: the renderer, the camera and its controls, the window's
// listeners, the animation loop, the HUD and the URL. What is left is one function, create(host),
// which is handed the page's renderer and camera and gives back an Interior: a scene, and the calls
// the page makes when a visitor steps in, each frame they are inside, and when they step out.
//
// In stage 1 the page imports this file straight from the repository, in development builds and for
// the home block only: it is trusted content of the dev world. In stage 2 a program runs in a
// sandboxed frame and the page mirrors its scene, and this file is what such a program is ported
// from. The seam below is what both stages share, so the page draws an interior the same way in both.
//
// THE FRAME. Metres, +Y up. The origin is on the ground in the middle of the part worth walking: the
// mouth of the alley, where it meets the main street. The standalone page had its origin in the
// middle of the main street instead, and all its numbers (scene.js, the views, the rain's volume,
// the road markings) are kept as they were: everything hangs under one group, `root`, placed at
// STREET, and the shaders that draw by position subtract STREET first. So a picture taken here is
// the standalone page's picture.
//
// THE RENDERER is the page's, which draws its own world with no tone mapping and no colour
// conversion. This program needs ACES tone mapping, sRGB output and shadow maps. The first two are
// done in the last node of its own pipeline and never touch the renderer. Shadow maps are a switch
// on the renderer itself: enter() sets it and leave() puts back what was there. create() needs the
// switch while it warms the shaders up, and sets and restores it inside each synchronous draw, so
// that no frame of the page ever sees it changed.
import * as THREE from 'three/webgpu';
import { texture, uniform, uniformArray, attribute, positionWorld, normalWorld, cameraPosition, float, vec2, vec3, vec4, mix, smoothstep, clamp, fract, floor, sin, cos, abs, length, normalize, cross, dot, max, min, pow, mod, step, hash, uv, varying, reflector, triplanarTexture, pass, screenUV, positionViewDirection, normalView, Fn, int, toneMapping, workingToColorSpace } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { buildScene } from './scene.js';

/** Where the standalone page's origin (the middle of the main street) lies in the interior's frame. */
const STREET = [1, 0, 4.5];

/**
 * The part meant to be walked, around the origin: the main street from the last bollards in the west
 * to a little east of the izakaya, both sidewalks up to the fronts and half a metre into them, and the
 * alley to its end wall. In the standalone page's numbers that is x from -13 to 11 and z from -14 to 5.
 * The height is that of the tallest front on the street (21.4 m), so that a box fitted to the extent,
 * 24 x 22 x 19 m, holds the silhouette exterior.js draws. Nothing stops a visitor at a wall: the two
 * buildings north of the road lie inside the extent and can be walked through.
 */
export const extent = { halfX: 12, halfZ: 9.5, height: 22 };

/**
 * Where a visitor should come in, and which way they then face. It is on the east edge, on the south
 * side of the road, two and a half metres behind the standalone page's hero camera and looking the
 * way it looks: down the wet street at the corner, the konbini and the bar sign, with the izakaya's
 * lantern on the right. `yaw` is in radians about +Y: 0 faces -Z, and a quarter turn (pi / 2) faces -X.
 */
export const entry = { position: [12, 0, 7.1], yaw: 0.98 };

/** The standalone page's cameras, in the interior's frame: [eye, looks at, vertical field of view in degrees]. */
export const views = Object.fromEntries(Object.entries({
  hero: [[8.6, 1.62, 2.3], [-3.5, 3.0, -6.5], 58], alley: [[0.4, 1.6, -1.2], [-0.6, 2.6, -12], 60], konbini: [[-5.5, 1.55, -1.4], [-8.5, 1.5, -6], 55], izakaya: [[5.2, 1.5, -1.7], [6.8, 1.7, -5], 55],
  vending: [[-3.0, 1.5, 1.2], [-4.9, 1.05, 4.2], 50], bicycle: [[-2.2, 1.0, 2.6], [-3.3, 0.6, 4.0], 45], silhouette: [[10.5, 1.6, 3.2], [-2, 11, -6], 70], wide: [[13.5, 5.5, 2.5], [-2, 1.5, -5], 62],
}).map(([name, [p, l, f]]) => [name, [p.map((v, i) => v + STREET[i]), l.map((v, i) => v + STREET[i]), f]]));

/**
 * The next frame of the page. A hidden tab gets no frames, so a timer stands in after a while: the
 * modelling must not wait for the tab to be looked at.
 */
const nextFrame = () => new Promise((resolve) => { let went = false; const go = () => { if (!went) { went = true; resolve(); } }; requestAnimationFrame(go); setTimeout(go, 120); });

/**
 * Makes the street. `host` is { renderer, camera, report }: the page's initialised WebGPURenderer, the
 * camera the page moves in the interior's frame, and a call that takes one short line of progress.
 * Resolves to the Interior once everything is modelled and the renderer has built every shader, so
 * that the first picture after enter() does not stall. Between its stages it reports and waits for a
 * frame, so the page goes on drawing its own world meanwhile.
 */
export async function create(host) {
  const { renderer } = host, report = host.report ?? (() => {});
  const cost = { stages: {}, longestStall: 0, waiting: 0, steps: [] }, T0 = performance.now();
  // One stage of the work: said, then done in one go, then the page gets a frame.
  let stageName = null, stageStart = 0;
  const endStage = () => { if (stageName === null) return; const ms = performance.now() - stageStart; cost.stages[stageName] = +((cost.stages[stageName] ?? 0) + ms).toFixed(1); cost.longestStall = Math.max(cost.longestStall, +ms.toFixed(1)); cost.steps.at(-1)[1] = Math.round(ms); stageName = null; };
  // `waiting` is the time spent between stages for the page's next frame to come: where it is long, the page's frames were.
  const stage = async (name, text) => { endStage(); report(text); const t = performance.now(); await nextFrame(); const waited = performance.now() - t; cost.waiting = +(cost.waiting + waited).toFixed(1); cost.steps.push([text, 0, Math.round(waited)]); stageName = name; stageStart = performance.now(); };

  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x04060b); scene.fog = new THREE.FogExp2(0x070a11, 0.011);
  const root = new THREE.Group(); root.name = 'street'; root.position.set(...STREET); scene.add(root);
  // The time of the weather. update() sets it, so the rain falls by the page's clock and stands still when the page does.
  const now = uniform(0);
  // A point and the eye as the standalone page's numbers have them: the street's own frame.
  const at = positionWorld.sub(vec3(...STREET)), eyeAt = cameraPosition.sub(vec3(...STREET));

  // ---------- textures computed in code ----------
  await stage('textures', 'street: textures');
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
  await stage('modelling', 'street: modelling');
  const S = await buildScene((part) => stage('modelling', `street: modelling ${part}`));
  await stage('surfaces', 'street: surfaces');
  const atlasTex = new THREE.CanvasTexture(S.atlas); atlasTex.colorSpace = THREE.SRGBColorSpace; atlasTex.anisotropy = 8;

  // ---------- finishes ----------
  const tri = (scale) => triplanarTexture(texture(noiseTex), null, null, float(scale), at, normalWorld);
  const upFacing = smoothstep(0.35, 0.9, normalWorld.y);
  function finish({ rough = 0.7, metal = 0, grime = 0.5, scale = 0.35, streak = 0.5, wet = 0.45, pattern = null, side = THREE.FrontSide, phys = null, env = 1 }) {
    const m = phys ? new THREE.MeshPhysicalNodeMaterial({ vertexColors: true, side, ...phys }) : new THREE.MeshStandardNodeMaterial({ vertexColors: true, side });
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
  const emit = (k) => { const m = new THREE.MeshBasicNodeMaterial({ vertexColors: false }); m.colorNode = attribute('color', 'vec3').mul(k); return m; };
  const emitTex = new THREE.MeshBasicNodeMaterial({ vertexColors: false }); emitTex.colorNode = texture(atlasTex, uv()).rgb.mul(attribute('color', 'vec3')).mul(2.2);
  const lanternMat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.6 }); lanternMat.emissiveNode = attribute('color', 'vec3').mul(float(0.55).mul(float(0.55).add(sin(at.y.mul(95)).mul(0.25))));
  const glass = new THREE.MeshPhysicalNodeMaterial({ color: 0x8fa6b0, transparent: true, opacity: 0.16, roughness: 0.04, metalness: 0.0, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 2.5 });
  const M = {
    concrete: finish({ rough: 0.85, grime: 0.55, streak: 0.8 }), tile: finish({ rough: 0.38, grime: 0.45, streak: 0.6, pattern: [0.24, 0.07, 'wall'] }), paver: finish({ rough: 0.7, grime: 0.5, wet: 0.55, pattern: [0.3, 0.3, 'xz'] }),
    metal: finish({ rough: 0.45, metal: 0.35, grime: 0.45, scale: 0.8, streak: 0.9 }), steel: finish({ rough: 0.3, metal: 0.9, grime: 0.3, scale: 1.5 }), paint: finish({ rough: 0.25, metal: 0.1, grime: 0.3, scale: 1.2, streak: 0.4, phys: { clearcoat: 1, clearcoatRoughness: 0.08 } }),
    plastic: finish({ rough: 0.4, grime: 0.35, scale: 1.2 }), dark: finish({ rough: 0.55, grime: 0.2, scale: 2 }), wood: finish({ rough: 0.6, grime: 0.5, scale: 2.5, streak: 0.3 }), rooftile: finish({ rough: 0.3, metal: 0.2, grime: 0.3, side: THREE.DoubleSide }),
    cloth: finish({ rough: 0.95, grime: 0.3, wet: 0, scale: 3, side: THREE.DoubleSide }), leaf: finish({ rough: 0.35, grime: 0.3, wet: 0.2, scale: 4, side: THREE.DoubleSide }), pot: finish({ rough: 0.5, grime: 0.5, scale: 3 }),
    bag: finish({ rough: 0.3, grime: 0.15, scale: 5, wet: 0.2 }), bottle: finish({ rough: 0.1, grime: 0.1, phys: { clearcoat: 1 } }), manhole: finish({ rough: 0.4, metal: 0.8, grime: 0.6, scale: 3 }), mirror: finish({ rough: 0.03, metal: 1, grime: 0.05, wet: 0 }),
    room: finish({ rough: 0.6, grime: 0.05, wet: 0, streak: 0 }), glass, emit: emit(1), neon: emit(5), emitTex, lantern: lanternMat,
  };
  const world = new THREE.Group(); root.add(world); let bufBytes = 0;
  for (const [name, b] of Object.entries(S.buffers)) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(b.position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(b.normal, 3)); g.setAttribute('color', new THREE.BufferAttribute(b.color, 3)); g.setAttribute('uv', new THREE.BufferAttribute(b.uv, 2)); g.setIndex(new THREE.BufferAttribute(b.index, 1));
    bufBytes += b.position.byteLength + b.normal.byteLength + b.color.byteLength + b.uv.byteLength + b.index.byteLength;
    const mesh = new THREE.Mesh(g, M[name] || M.concrete); mesh.name = name; const lit = !['emit', 'neon', 'emitTex', 'glass'].includes(name); mesh.castShadow = lit && name !== 'room'; mesh.receiveShadow = lit; if (name === 'glass') mesh.renderOrder = 5; world.add(mesh);
  }

  // ---------- lights ----------
  await stage('lights', 'street: lights');
  let envTarget = null;
  const LK = 0.7; root.add(new THREE.HemisphereLight(0x1c2a44, 0x0a0808, 0.3));
  for (const l of S.lights) { const p = new THREE.PointLight(l.c, l.i * LK, l.d, 1.8); p.position.set(...l.p); root.add(p); }
  S.lamps.forEach((lp, i) => { const s = new THREE.SpotLight(0xcfe0ff, 170, 22, 1.05, 0.7, 1.7); s.position.set(...lp); s.target.position.set(lp[0], 0, lp[2]); s.castShadow = true; s.shadow.mapSize.set(2048, 2048); s.shadow.bias = -0.0015; s.shadow.camera.near = 0.3; s.shadow.camera.far = 24; root.add(s, s.target); });
  // environment map made in code: dark sky with coloured sign panels around
  { const es = new THREE.Scene(); es.background = new THREE.Color(0x05070c); const pm = (c, k) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide });
    const box = (c, k, x, y, z, w, h, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), pm(c, k)); m.position.set(x, y, z); m.rotation.y = ry; es.add(m); };
    box(0xe6fff0, 6, -8, 1, -9, 10, 2.4, 0); box(0xff5a22, 5, 8, 1, -9, 5, 2, 0); box(0xff2bd6, 6, -10, 2, 2, 3, 1, Math.PI / 2); box(0x35f0ff, 5, 10, 3, 3, 2, 3, -Math.PI / 2); box(0xcfe0ff, 8, 0, 9, 0, 2, 2, 0); box(0xffc030, 4, 3, 4, 10, 1.5, 4, Math.PI); box(0x8a50ff, 4, -4, 5, 10, 1.2, 4, Math.PI); box(0x223044, 1, 0, 14, 0, 60, 60, 0);
    const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 16, 8), new THREE.MeshBasicMaterial({ color: 0x0a1020, side: THREE.BackSide })); es.add(sky);
    const pmrem = new THREE.PMREMGenerator(renderer); envTarget = pmrem.fromScene(es, 0.03); pmrem.dispose(); es.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    scene.environment = envTarget.texture; scene.environmentIntensity = 0.4; }

  // ---------- wet ground with planar reflection, puddles and ripples; rain, splashes, mist ----------
  await stage('weather', 'street: road and rain');
  const refl = reflector({ resolutionScale: 0.5 }); refl.target.rotateX(-Math.PI / 2); refl.target.position.y = 0.004; root.add(refl.target);
  const wp = at.xz;
  const puddleN = texture(noiseTex, wp.mul(0.021)).r.mul(0.7).add(texture(noiseTex, wp.mul(0.083)).g.mul(0.3));
  const gutter = smoothstep(1.9, 2.9, abs(at.z)).mul(0.16);
  const puddle = smoothstep(0.5, 0.56, puddleN.add(gutter));
  const ripple = Fn(([p]) => { let off = vec2(0); for (let L = 0; L < 3; L++) { const s = [2.3, 3.7, 1.4][L], q = p.mul(s).add(L * 17.3), cell = floor(q), f = fract(q).sub(0.5), h = hash(cell.x.mul(127.1).add(cell.y.mul(311.7)).add(L)), ph = fract(now.mul(0.75 + L * 0.2).add(h.mul(7))), c = vec2(hash(cell.x.add(cell.y.mul(57))).sub(0.5), hash(cell.y.add(cell.x.mul(91))).sub(0.5)).mul(0.4), dv = f.sub(c), d = length(dv), rr = ph.mul(0.45), ring = sin(d.sub(rr).mul(70)).mul(smoothstep(0.07, 0.0, abs(d.sub(rr)))).mul(float(1).sub(ph)); off = off.add(normalize(dv.add(1e-4)).mul(ring)); } return off; });
  const grain = texture(noiseTex, wp.mul(1.9)).ba.sub(0.5), grain2 = texture(noiseTex, wp.mul(0.37)).rg.sub(0.5);
  const rip = ripple(wp);
  refl.uvNode = refl.uvNode.add(mix(vec2(grain.x.mul(0.012), grain.y.mul(0.07).add(grain2.y.mul(0.05))), rip.mul(0.012), puddle));
  const ground = new THREE.MeshStandardNodeMaterial();
  const mk = texture(markTex, wp.add(20).div(40)).r;
  const asphalt = mix(vec3(0.028, 0.03, 0.034), vec3(0.06, 0.06, 0.062), texture(noiseTex, wp.mul(2.7)).a).mul(float(0.7).add(grain2.x.mul(0.6)));
  ground.colorNode = mix(mix(asphalt, vec3(0.62, 0.62, 0.58), mk.mul(0.8)), vec3(0.012, 0.014, 0.018), puddle.mul(0.85));
  ground.roughnessNode = mix(float(0.42).add(grain.x.mul(0.3)), float(0.03), puddle);
  ground.metalnessNode = float(0);
  const ndv = clamp(dot(normalView, positionViewDirection), 0, 1), fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 4.0)));
  ground.emissiveNode = refl.rgb.mul(mix(float(0.3), float(0.9), puddle)).mul(fres.mul(0.95).add(0.02));
  const gm = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), ground); gm.rotation.x = -Math.PI / 2; gm.receiveShadow = true; root.add(gm);
  const skyMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false, depthWrite: false }); const up = clamp(normalize(at).y, 0, 1);
  skyMat.colorNode = mix(vec3(0.05, 0.03, 0.05), vec3(0.004, 0.007, 0.016), pow(up, 0.45)).add(texture(noiseTex, at.xz.mul(0.004)).r.mul(0.02));
  const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 12), skyMat); sky.renderOrder = -10; root.add(sky);

  // ---------- rain, splashes, mist (all moved on the GPU) ----------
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
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    const dist = length(eyeAt.sub(p0));
    m.positionNode = p0.add(side.mul(aC.x.mul(max(float(0.0028), dist.mul(0.00075))))).sub(wind.mul(aC.y.mul(aR.mul(0.35).add(0.35))));
    m.colorNode = varying(lightSum(p0).mul(smoothstep(0.6, 3.5, dist)).mul(clamp(float(0.004).div(max(float(0.0028), dist.mul(0.00075))), 0.25, 1))).mul(0.075).mul(sin(aC.y.mul(3.14159)).mul(0.7).add(0.3)).mul(float(1).sub(abs(aC.x)).mul(0.6).add(0.4)); m.opacityNode = float(1);
    const rain = new THREE.Mesh(g, m); rain.frustumCulled = false; rain.renderOrder = 8; root.add(rain); }
  const SPL = 5000;
  { const pos = new Float32Array(SPL * 12), corner = new Float32Array(SPL * 8), rnd = new Float32Array(SPL * 4), idx = new Uint32Array(SPL * 6);
    for (let i = 0; i < SPL; i++) { const r = Math.random(); for (let k = 0; k < 4; k++) { corner.set([k % 2 ? 1 : -1, k < 2 ? -1 : 1], i * 8 + k * 2); rnd[i * 4 + k] = r; } idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1], i * 6); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2)); g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 1)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const aC = attribute('aCorner', 'vec2'), aR = attribute('aRnd', 'float'), cyc = now.mul(aR.mul(0.8).add(1.6)).add(aR.mul(37)), ph = fract(cyc), id = floor(cyc).add(aR.mul(1000));
    const c = vec2(hash(id).mul(34).sub(17), hash(id.mul(1.37).add(5)).mul(34).sub(17));
    const onRoad = max(step(abs(c.y), 3.0), step(abs(c.x), 1.6).mul(step(c.y, -3.0)));
    const centre = vec3(c.x, mix(float(0.165), float(0.012), onRoad), c.y);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    m.positionNode = centre.add(vec3(aC.x, 0, aC.y).mul(0.09)).add(vec3(0, 1, 0).mul(max(float(0), aC.y).mul(0)));
    const d = length(aC), ring = smoothstep(0.16, 0.0, abs(d.sub(ph.mul(0.85)))).add(smoothstep(0.25, 0, d).mul(smoothstep(0.3, 0, ph)).mul(2));
    m.colorNode = varying(lightSum(centre)).mul(0.11).mul(ring).mul(float(1).sub(ph)); m.opacityNode = float(1);
    const sp = new THREE.Mesh(g, m); sp.frustumCulled = false; sp.renderOrder = 7; root.add(sp); }
  for (const mi of S.mists) { const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }); const d = length(uv().sub(0.5)).mul(2); const c = new THREE.Color(mi.c);
    const drift = texture(noiseTex, uv().mul(0.35).add(vec2(now.mul(0.012), now.mul(-0.02)))).r;
    m.colorNode = vec3(c.r, c.g, c.b).mul(pow(clamp(float(1).sub(d), 0, 1), 2.2)).mul(mi.a).mul(drift.mul(0.9).add(0.45)); const s = new THREE.Sprite(m); s.position.set(...mi.p); s.scale.setScalar(mi.s); s.renderOrder = 9; root.add(s); }

  // ---------- post-processing ----------
  // The pass looks through a camera of this program's own, which takes the place and the lens of the
  // page's camera before every picture. The page's camera is never moved, and create() can still warm
  // the shaders up from where a visitor will stand, whatever the page's camera looks at meanwhile.
  const eye = new THREE.PerspectiveCamera(58, 16 / 9, 0.05, 200);
  const sight = (camera) => { camera.updateWorldMatrix(true, false); camera.matrixWorld.decompose(eye.position, eye.quaternion, eye.scale); eye.near = camera.near; eye.far = camera.far; eye.fov = camera.fov; eye.aspect = camera.aspect; eye.projectionMatrix.copy(camera.projectionMatrix); eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse); eye.updateMatrixWorld(true); };
  const pipeline = new THREE.RenderPipeline(renderer), scenePass = pass(scene, eye), col = scenePass.getTextureNode('output');
  const bl = bloom(col, 0.38, 0.6, 1.1), vig = smoothstep(1.05, 0.35, length(screenUV.sub(0.5)).mul(1.25));
  const grainN = hash(screenUV.x.mul(1913.7).add(screenUV.y.mul(7919.3)).add(now.mul(60))).sub(0.5).mul(0.012);
  const graded = col.add(bl).mul(vig.mul(0.55).add(0.45)).add(grainN);
  // The standalone page left tone mapping and the colour space to its renderer. This renderer is the
  // page's and does neither, so both are the last step here: ACES at exposure 1, then sRGB.
  pipeline.outputColorTransform = false;
  pipeline.outputNode = workingToColorSpace(toneMapping(THREE.ACESFilmicToneMapping, float(1), vec4(graded.rgb, 1)), THREE.SRGBColorSpace);

  // ---------- what must change on the renderer, and only while it draws the street ----------
  let kept = null;
  const take = () => { if (kept !== null) return; kept = { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type }; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; };
  const give = () => { if (kept === null) return; renderer.shadowMap.enabled = kept.enabled; renderer.shadowMap.type = kept.type; kept = null; };

  // ---------- warming up ----------
  // The renderer builds a material's shaders in the frame that first draws it, and each costs tens of
  // milliseconds. So every drawn thing is shown once here, one more each frame of the page, in a real
  // picture that goes to an 8 x 8 target and not to the canvas (decision 57 of the design). The
  // picture is taken from the entry, where the mirror in the road and both lamps' shadows are in use.
  {
    const drawn = []; scene.traverse((o) => { if (o.isMesh || o.isSprite) drawn.push(o); });
    // The road first: it holds the mirror, so everything after it is also built for the mirror's picture.
    drawn.sort((a, b) => (b === gm) - (a === gm));
    const small = new THREE.RenderTarget(8, 8), was = drawn.map((o) => o.frustumCulled);
    for (const o of drawn) { o.visible = false; o.frustumCulled = false; }
    eye.position.set(entry.position[0], 1.62, entry.position[2]); eye.rotation.set(0, entry.yaw, 0, 'YXZ'); eye.updateProjectionMatrix(); eye.updateMatrixWorld(true);
    for (let i = 0; i < drawn.length; i++) {
      await stage('compiling', `street: compiling ${i + 1} of ${drawn.length}`);
      drawn[i].visible = true;
      const target = renderer.getRenderTarget(); take();
      try { renderer.setRenderTarget(small); pipeline.render(); } finally { renderer.setRenderTarget(target); give(); }
    }
    endStage();
    await renderer.backend.device?.queue.onSubmittedWorkDone();
    drawn.forEach((o, i) => { o.frustumCulled = was[i]; });
    small.dispose();
  }
  endStage();
  cost.total = +(performance.now() - T0).toFixed(1);
  cost.audit = S.audit; cost.lights = S.lights.length + 3; cost.bufferBytes = bufBytes;
  report('street: ready');

  // ---------- rain sound, synthesised: filtered noise ----------
  // A browser lets sound start only after the visitor has touched the page. If it has not let this
  // one start yet, update() asks again now and then.
  let audio = null, gain = null, inside = false, asked = 0;
  const startSound = () => {
    if (audio === null) {
      audio = new AudioContext(); const n = audio.sampleRate * 3, buf = audio.createBuffer(2, n, audio.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); let b = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = b * 0.82 + w * 0.18; d[i] = (w * 0.35 + b * 0.9) * (0.8 + 0.2 * Math.sin(i / n * Math.PI * 2 * 3)); } }
      const src = audio.createBufferSource(); src.buffer = buf; src.loop = true; const hp = audio.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900; const lp = audio.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7000;
      gain = audio.createGain(); gain.gain.value = 0; src.connect(hp).connect(lp).connect(gain).connect(audio.destination); src.start();
    }
    audio.resume().catch(() => {});
    gain.gain.cancelScheduledValues(audio.currentTime); gain.gain.setTargetAtTime(0.16, audio.currentTime, 0.4);
  };
  const stopSound = () => { if (audio === null) return; gain.gain.cancelScheduledValues(audio.currentTime); gain.gain.setTargetAtTime(0, audio.currentTime, 0.15); const a = audio; setTimeout(() => { if (!inside && a.state === 'running') a.suspend().catch(() => {}); }, 900); };

  return {
    scene, extent, entry, views,
    /** What making the street cost, in milliseconds by stage, for whoever measures it. */
    cost,
    update(time, delta) {
      now.value = time;
      if (inside && audio !== null && audio.state !== 'running' && time - asked > 1) { asked = time; audio.resume().catch(() => {}); }
    },
    render() { sight(host.camera); pipeline.render(); },
    // Every target here (the scene's picture, the mirror at half size, the bloom's steps) takes its
    // size from the renderer's drawing buffer when it is next drawn, so there is nothing to do but
    // remember what was said. Stage 2 will need the numbers: its renderer is on the other side.
    resize(width, height, pixelRatio) { cost.size = [width, height, pixelRatio]; },
    enter() { inside = true; take(); try { startSound(); } catch { /* no sound on this device */ } },
    leave() { inside = false; give(); stopSound(); },
    dispose() {
      inside = false; give(); if (audio !== null) { audio.close().catch(() => {}); audio = null; }
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); o.shadow?.dispose?.(); });
      for (const t of [noiseTex, markTex, atlasTex]) t.dispose();
      envTarget?.dispose(); scene.environment = null;
      refl.dispose?.(); bl.dispose?.(); scenePass.dispose?.(); pipeline.dispose();
    },
  };
}
