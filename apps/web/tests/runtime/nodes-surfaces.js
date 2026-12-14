// The street's surfaces: the materials dev/blocks/street/main.js makes, with the street standing
// unturned and its own origin at STREET. Each is written ONCE as a function of `t`: whatever
// 'three/tsl' is. nodes-page.js calls each twice, with the sandbox's kit (and sends what comes out
// across as tables) and with three's own TSL, and compares the two pictures. So what is compared is
// one source text read by the two things that claim to mean the same by it.
//
// Three names differ between the two, as they do for a program: `t.mirror` (three: `reflector`),
// `t.sceneColor` (three: a pass's output) and `t.bloom` (three: the addon). nodes-page.js gives the
// three-side `t` those names with three's own things behind them.
//
// Each surface returns { type, params, nodes, on }: the material's kind (the wire's MatType), the
// parameters three's constructor of that kind takes, the node properties, and what it is drawn on.

export const STREET = [1, 0, 4.5];

export function surfaces(t, THREE, env) {
  const { texture, uniform, uniformArray, attribute, positionWorld, normalWorld, cameraPosition, float, int, vec2, vec3, vec4, mix, smoothstep, clamp, fract, floor, sin, abs, length, normalize, cross, dot, max, pow, mod, step, hash, uv, varying, triplanarTexture, screenUV, positionViewDirection, normalView, Fn } = t;
  const { noiseTex, markTex, atlasTex, lights, lamps } = env;
  const out = {};
  const now = uniform(0);
  const at = positionWorld.sub(vec3(...STREET)), eyeAt = cameraPosition.sub(vec3(...STREET));

  // ---------- finishes ----------
  const tri = (scale) => triplanarTexture(texture(noiseTex), null, null, float(scale), at, normalWorld);
  const upFacing = smoothstep(0.35, 0.9, normalWorld.y);
  function finish({ rough = 0.7, metal = 0, grime = 0.5, scale = 0.35, streak = 0.5, wet = 0.45, pattern = null, side = THREE.FrontSide, phys = null, env: envI = 1 }) {
    const n1 = tri(scale), n2 = tri(scale * 9.1);
    const vert = float(1).sub(abs(normalWorld.y));
    const st = texture(noiseTex, vec2(at.x.add(at.z).mul(0.9), at.y.mul(0.035))).g;
    const streaks = smoothstep(0.45, 0.8, st).mul(vert).mul(streak);
    const dirt = n1.r.mul(0.65).add(n2.g.mul(0.35));
    let shade = float(1).sub(smoothstep(0.25, 0.85, dirt).mul(grime)).mul(float(1).sub(streaks.mul(0.55)));
    let r = float(rough).add(n2.b.sub(0.5).mul(0.25)).sub(upFacing.mul(wet)).sub(streaks.mul(0.35));
    if (pattern) { const [tw, th, plane] = pattern; const pu = plane === 'xz' ? at.xz : vec2(at.x.add(at.z), at.y); const row = floor(pu.y.div(th)); const q = vec2(pu.x.div(tw).add(row.mul(0.5)), pu.y.div(th)); const f = fract(q), id = floor(q); const grout = max(smoothstep(0.93, 0.98, f.x), smoothstep(0.88, 0.96, f.y)); shade = shade.mul(mix(float(0.82).add(hash(id.x.mul(17.3).add(id.y.mul(113.1))).mul(0.3)), float(0.45), grout)); r = r.add(grout.mul(0.35)); }
    return { type: phys ? 'physical' : 'standard', params: { vertexColors: true, side, ...(phys || {}), envMapIntensity: envI }, nodes: { colorNode: vec3(shade), roughnessNode: clamp(r, 0.04, 1), metalnessNode: float(metal) }, on: 'shape' };
  }
  const F = {
    concrete: { rough: 0.85, grime: 0.55, streak: 0.8 }, tile: { rough: 0.38, grime: 0.45, streak: 0.6, pattern: [0.24, 0.07, 'wall'] }, paver: { rough: 0.7, grime: 0.5, wet: 0.55, pattern: [0.3, 0.3, 'xz'] },
    metal: { rough: 0.45, metal: 0.35, grime: 0.45, scale: 0.8, streak: 0.9 }, steel: { rough: 0.3, metal: 0.9, grime: 0.3, scale: 1.5 }, paint: { rough: 0.25, metal: 0.1, grime: 0.3, scale: 1.2, streak: 0.4, phys: { clearcoat: 1, clearcoatRoughness: 0.08 } },
    plastic: { rough: 0.4, grime: 0.35, scale: 1.2 }, dark: { rough: 0.55, grime: 0.2, scale: 2 }, wood: { rough: 0.6, grime: 0.5, scale: 2.5, streak: 0.3 }, rooftile: { rough: 0.3, metal: 0.2, grime: 0.3, side: THREE.DoubleSide },
    cloth: { rough: 0.95, grime: 0.3, wet: 0, scale: 3, side: THREE.DoubleSide }, leaf: { rough: 0.35, grime: 0.3, wet: 0.2, scale: 4, side: THREE.DoubleSide }, pot: { rough: 0.5, grime: 0.5, scale: 3 },
    bag: { rough: 0.3, grime: 0.15, scale: 5, wet: 0.2 }, bottle: { rough: 0.1, grime: 0.1, phys: { clearcoat: 1 } }, manhole: { rough: 0.4, metal: 0.8, grime: 0.6, scale: 3 }, mirror: { rough: 0.03, metal: 1, grime: 0.05, wet: 0 },
    room: { rough: 0.6, grime: 0.05, wet: 0, streak: 0 },
  };
  for (const [name, f] of Object.entries(F)) out[`finish ${name}`] = finish(f);

  // ---------- emitters, lantern, glass ----------
  const emit = (k) => ({ type: 'basic', params: { vertexColors: false }, nodes: { colorNode: attribute('color', 'vec3').mul(k) }, on: 'shape' });
  out.emit = emit(1); out.neon = emit(5);
  out.emitTex = { type: 'basic', params: { vertexColors: false }, nodes: { colorNode: texture(atlasTex, uv()).rgb.mul(attribute('color', 'vec3')).mul(2.2) }, on: 'shape' };
  out.lantern = { type: 'standard', params: { vertexColors: true, roughness: 0.6 }, nodes: { emissiveNode: attribute('color', 'vec3').mul(float(0.55).mul(float(0.55).add(sin(at.y.mul(95)).mul(0.25)))) }, on: 'shape' };
  out.glass = { type: 'physical', params: { color: 0x8fa6b0, transparent: true, opacity: 0.16, roughness: 0.04, metalness: 0.0, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 2.5 }, nodes: {}, on: 'shape' };

  // ---------- wet ground ----------
  const wp = at.xz;
  const puddleN = texture(noiseTex, wp.mul(0.021)).r.mul(0.7).add(texture(noiseTex, wp.mul(0.083)).g.mul(0.3));
  const gutter = smoothstep(1.9, 2.9, abs(at.z)).mul(0.16);
  const puddle = smoothstep(0.5, 0.56, puddleN.add(gutter));
  const ripple = Fn(([p]) => { let off = vec2(0); for (let L = 0; L < 3; L++) { const s = [2.3, 3.7, 1.4][L], q = p.mul(s).add(L * 17.3), cell = floor(q), f = fract(q).sub(0.5), h = hash(cell.x.mul(127.1).add(cell.y.mul(311.7)).add(L)), ph = fract(now.mul(0.75 + L * 0.2).add(h.mul(7))), c = vec2(hash(cell.x.add(cell.y.mul(57))).sub(0.5), hash(cell.y.add(cell.x.mul(91))).sub(0.5)).mul(0.4), dv = f.sub(c), d = length(dv), rr = ph.mul(0.45), ring = sin(d.sub(rr).mul(70)).mul(smoothstep(0.07, 0.0, abs(d.sub(rr)))).mul(float(1).sub(ph)); off = off.add(normalize(dv.add(1e-4)).mul(ring)); } return off; });
  const grain = texture(noiseTex, wp.mul(1.9)).ba.sub(0.5), grain2 = texture(noiseTex, wp.mul(0.37)).rg.sub(0.5);
  const rip = ripple(wp);
  // The road's mirror, facing up at y 0.004 and drawn at half the size. With three's own TSL it is reflector({ resolutionScale: 0.5 }), its uvNode moved by `distort`.
  const refl = t.mirror({ y: 0.004, resolution: 0.5, distort: mix(vec2(grain.x.mul(0.012), grain.y.mul(0.07).add(grain2.y.mul(0.05))), rip.mul(0.012), puddle) });
  const mk = texture(markTex, wp.add(20).div(40)).r;
  const asphalt = mix(vec3(0.028, 0.03, 0.034), vec3(0.06, 0.06, 0.062), texture(noiseTex, wp.mul(2.7)).a).mul(float(0.7).add(grain2.x.mul(0.6)));
  const ndv = clamp(dot(normalView, positionViewDirection), 0, 1), fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 4.0)));
  out.ground = { type: 'standard', params: {}, on: 'ground', nodes: {
    colorNode: mix(mix(asphalt, vec3(0.62, 0.62, 0.58), mk.mul(0.8)), vec3(0.012, 0.014, 0.018), puddle.mul(0.85)),
    roughnessNode: mix(float(0.42).add(grain.x.mul(0.3)), float(0.03), puddle), metalnessNode: float(0),
    emissiveNode: refl.rgb.mul(mix(float(0.3), float(0.9), puddle)).mul(fres.mul(0.95).add(0.02)) } };

  // ---------- sky ----------
  const up = clamp(normalize(at).y, 0, 1);
  out.sky = { type: 'basic', params: { side: THREE.BackSide, fog: false, depthWrite: false }, on: 'sky', nodes: { colorNode: mix(vec3(0.05, 0.03, 0.05), vec3(0.004, 0.007, 0.016), pow(up, 0.45)).add(texture(noiseTex, at.xz.mul(0.004)).r.mul(0.02)) } };

  // ---------- rain, splashes, mist ----------
  const top = lights.slice().sort((a, b) => b.i - a.i).slice(0, 14).concat(lamps.map((p) => ({ p, c: 0xcfe0ff, i: 60 })));
  const uLP = uniformArray(top.map((l) => new THREE.Vector3(...l.p))), uLC = uniformArray(top.map((l) => { const c = new THREE.Color(l.c); return new THREE.Vector3(c.r, c.g, c.b).multiplyScalar(l.i); }));
  const lightSum = (p) => { let s = vec3(0.012, 0.015, 0.02); for (let i = 0; i < top.length; i++) { const d = p.sub(uLP.element(i)); s = s.add(uLC.element(i).div(dot(d, d).add(0.6))); } return s; };
  const HT = 17;
  { const aB = attribute('position', 'vec3'), aC = attribute('aCorner', 'vec2'), aR = attribute('aRnd', 'float');
    const y = mod(aB.y.sub(now.mul(aR.mul(4).add(11))), HT), wind = normalize(vec3(0.07, -1, 0.03));
    const p0 = vec3(aB.x.add(y.mul(-0.07)), y, aB.z.add(y.mul(-0.03))), side = normalize(cross(wind, eyeAt.sub(p0)));
    const dist = length(eyeAt.sub(p0));
    out.rain = { type: 'basic', params: { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide }, on: 'rain', nodes: {
      positionNode: p0.add(side.mul(aC.x.mul(max(float(0.0028), dist.mul(0.00075))))).sub(wind.mul(aC.y.mul(aR.mul(0.35).add(0.35)))),
      colorNode: varying(lightSum(p0).mul(smoothstep(0.6, 3.5, dist)).mul(clamp(float(0.004).div(max(float(0.0028), dist.mul(0.00075))), 0.25, 1))).mul(0.075).mul(sin(aC.y.mul(3.14159)).mul(0.7).add(0.3)).mul(float(1).sub(abs(aC.x)).mul(0.6).add(0.4)),
      opacityNode: float(1) } }; }
  { const aC = attribute('aCorner', 'vec2'), aR = attribute('aRnd', 'float'), cyc = now.mul(aR.mul(0.8).add(1.6)).add(aR.mul(37)), ph = fract(cyc), id = floor(cyc).add(aR.mul(1000));
    const c = vec2(hash(id).mul(34).sub(17), hash(id.mul(1.37).add(5)).mul(34).sub(17));
    const onRoad = max(step(abs(c.y), 3.0), step(abs(c.x), 1.6).mul(step(c.y, -3.0)));
    const centre = vec3(c.x, mix(float(0.165), float(0.012), onRoad), c.y);
    const d = length(aC), ring = smoothstep(0.16, 0.0, abs(d.sub(ph.mul(0.85)))).add(smoothstep(0.25, 0, d).mul(smoothstep(0.3, 0, ph)).mul(2));
    out.splashes = { type: 'basic', params: { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }, on: 'splashes', nodes: {
      positionNode: centre.add(vec3(aC.x, 0, aC.y).mul(0.09)).add(vec3(0, 1, 0).mul(max(float(0), aC.y).mul(0))),
      colorNode: varying(lightSum(centre)).mul(0.11).mul(ring).mul(float(1).sub(ph)), opacityNode: float(1) } }; }
  { const mi = { c: 0xff5a22, a: 0.5 }, d = length(uv().sub(0.5)).mul(2), c = new THREE.Color(mi.c);
    const drift = texture(noiseTex, uv().mul(0.35).add(vec2(now.mul(0.012), now.mul(-0.02)))).r;
    out.mist = { type: 'sprite', params: { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }, on: 'mist', nodes: { colorNode: vec3(c.r, c.g, c.b).mul(pow(clamp(float(1).sub(d), 0, 1), 2.2)).mul(mi.a).mul(drift.mul(0.9).add(0.45)) } }; }

  // ---------- the post chain: the picture's final colour before tone mapping ----------
  if (t.sceneColor && t.bloom) { const col = t.sceneColor, bl = t.bloom(col, 0.38, 0.6, 1.1), vig = smoothstep(1.05, 0.35, length(screenUV.sub(0.5)).mul(1.25));
    const grainN = hash(screenUV.x.mul(1913.7).add(screenUV.y.mul(7919.3)).add(now.mul(60))).sub(0.5).mul(0.012);
    out.post = { type: 'post', on: 'post', nodes: { output: vec4(col.add(bl).mul(vig.mul(0.55).add(0.45)).add(grainN).rgb, 1) } }; }

  // ---------- not the street's: the operations it does not use, so that each is drawn at least once ----------
  { const { select, greaterThan, lessThan, greaterThanEqual, and, or, not, frontFacing, mx_noise_float, mx_fractal_noise_float, mx_worley_noise_float, remap, atan, reflect, refract, color, saturate, oneMinus, exp, sign, round, ceil, distance, vertexColor, bumpMap, sqrt, negate, tan, positionLocal, normalLocal, log2, min, cos, equal } = t;
    // A select read three times, and tests joined with and, or, not.
    const s = select(greaterThan(sin(at.x.mul(4)), 0), vec3(1, 0.3, 0.1), vec3(0.1, 0.3, 1)), low = and(lessThan(at.y, 1), frontFacing), far = not(greaterThanEqual(at.z, 0));
    out['x select'] = { type: 'basic', params: {}, on: 'shape', nodes: { colorNode: s.mul(s.r.add(0.5)).add(s.b.mul(0.2)).add(select(or(low, far), 0.25, 0)).mul(select(equal(floor(at.x), 0), 0.5, 1)) } };
    out['x noise'] = { type: 'basic', params: {}, on: 'shape', nodes: { colorNode: vec3(mx_noise_float(at.mul(2)), mx_fractal_noise_float(at.mul(1.5), 2, 2, 0.5), mx_worley_noise_float(at.mul(2))).mul(0.5).add(0.5) } };
    out['x discard'] = { type: 'basic', params: { side: THREE.DoubleSide }, on: 'shape', nodes: { colorNode: vertexColor().rgb, opacityNode: t.discard(lessThan(fract(at.y.mul(3).add(at.x)), 0.3), 1) } };
    const pick = uLC.element(int(floor(fract(at.x.mul(0.5)).mul(3)))), ang = remap(atan(at.z, at.x), -3.1416, 3.1416, 0, 1), rf = reflect(normalize(at.sub(vec3(0, 2, 6))), normalWorld), rr = refract(normalize(at.sub(vec3(0, 2, 6))), normalWorld, 0.7);
    out['x misc'] = { type: 'basic', params: {}, on: 'shape', nodes: { colorNode: saturate(normalize(pick).mul(ang.add(0.3))).add(color(0xff8844).mul(oneMinus(saturate(distance(at, vec3(0, 1.7, 0)).mul(0.5))))).add(rf.mul(0.1)).add(rr.y.mul(0.1)).add(vec3(sign(at.x), round(at.y), ceil(at.z)).mul(0.03)).add(exp(negate(sqrt(abs(at.x)))).mul(0.2)).add(min(tan(at.y), 1).mul(cos(at.z)).mul(0.05)).add(log2(abs(positionLocal.x).add(1)).mul(normalLocal.y).mul(0.1)) } };
    out['x bump'] = { type: 'standard', params: { roughness: 0.4 }, on: 'shape', nodes: { normalNode: bumpMap(texture(noiseTex, uv().mul(3)).r, 3), colorNode: vec3(0.6, 0.6, 0.65) } }; }

  { const { dFdx, dFdy, fwidth, normalMap, asin, acos, exp2, log, inverseSqrt, positionView, positionWorldDirection, bool, select, time, vertexIndex, lessThanEqual, greaterThan, saturate } = t;
    // The rest: derivatives, a texture read at a level and at the second UVs' place, conversions, what the page fills in (time, multiplied away: the two pictures are not taken at one moment).
    const edge = fwidth(at.y.mul(4)).add(abs(dFdx(at.x)).add(abs(dFdy(at.z)))).mul(8), blurred = texture(noiseTex, uv().mul(2), 4).rgb, inv = inverseSqrt(abs(at.x).add(1)), arc = asin(saturate(at.y.mul(0.2))).add(acos(saturate(at.x.mul(0.2)))).mul(0.2);
    const conv = vec4(vec2(float(int(at.y.mul(3))).mul(0.2), select(bool(lessThanEqual(at.z, 0)), 0.2, 0.6)), exp2(at.x.mul(0.3)).mul(0.2), 1), idx = varying(float(vertexIndex).mul(0.002)), depthN = log(positionView.z.negate().add(1)).mul(0.2);
    out['x rest'] = { type: 'basic', params: {}, on: 'shape', nodes: { colorNode: conv.rgb.add(blurred.mul(0.5)).add(vec3(edge, inv.mul(0.2), arc)).add(time.mul(0)).add(fract(idx).mul(0.2)).add(depthN) } };
    out['x normal'] = { type: 'standard', params: { roughness: 0.3 }, on: 'shape', nodes: { normalNode: normalMap(texture(noiseTex, uv().mul(4)), 1), colorNode: vec3(0.6, 0.62, 0.65) } };
    const d = positionWorldDirection;
    out['x background'] = { type: 'background', on: 'background', nodes: { backgroundNode: mix(vec3(0.6, 0.3, 0.2), vec3(0.05, 0.1, 0.4), saturate(d.y.mul(2).add(0.5))).add(select(greaterThan(sin(d.x.mul(20)).mul(sin(d.z.mul(20))), 0.6), 0.3, 0)) } }; }

  return { surfaces: out, now, uniforms: [now, uLP, uLC] };
}
