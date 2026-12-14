import * as T from 'three';
import { paint, tau, lit } from './studio.js';
import { ambience } from './sound.js';

export const title = 'Cloud forest', seed = 710, size = [20, 22, 20], exposure = 1.14, strength = 0.27;
export const views = {
  crossing: [[0, 1.62, 7], [0, 2.65, -7], 61],
  pool: [[-1.42, 1.6, -4.7], [2, 2, -10], 63],
  canopy: [[0, 1.62, 0], [4, 16, 3], 74],
};

export function sound() {
  return ambience(0.75, t => {
    const a = (t + 1) % 4;
    const b = a % 0.31;
    return a < 0.93 ? Math.sin(tau * b * (1720 + 510 * a - 1350 * b)) * Math.sin(b / 0.31 * Math.PI) ** 6 * 0.068 : 0;
  });
}

export function build(s) {
  const { scene, rand, range, pick, part, box, ball, rod, tube, panel, haze, surface, basic, shadow } = s;
  scene.background = new T.Color(0xc5f7d4);
  scene.fog = new T.FogExp2(0x92cfb7, 0.039);
  scene.add(new T.HemisphereLight(0xd2fffa, 0x688259, 1.36));
  const sun = new T.DirectionalLight(0xffedab, 2.1);
  sun.position.set(6, 13, -6);
  scene.add(sun);
  const bark = surface({ map: paint(256, 512, (g, w, h) => {
    g.fillStyle = '#9b8b70'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 8500; i++) {
      g.fillStyle = pick(['#261a1366', '#fff5d833', '#57934044']);
      g.fillRect(rand() * w, rand() * h, range(0.3, 5), range(3, 140));
    }
  }) });
  const rock = new T.DodecahedronGeometry(1, 0);
  function boulder(x, y, z, r) {
    const a = [range(-0.3, 0.3), rand() * tau, range(-0.22, 0.22)];
    part(rock, [x, y, z], [r, r * 0.81, r], pick([0x354442, 0x263335, 0x44504b]), s.matte, a);
    part(rock, [x, y + r * 0.42, z], [r * 0.96, r * 0.48, r], pick([0x546723, 0x344e1d, 0x61782b]), s.matte, a);
  }
  // Broad tropical leaves with a pleated central vein, tapered tips and split edges.
  const leafMap = paint(128, 256, (g, w, h) => {
    g.fillStyle = '#bece94'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 140; i++) {
      g.strokeStyle = pick(['#ffffdd77', '#264d1a66']);
      g.beginPath(); g.moveTo(0, i * 2 - 27); g.lineTo(64, i * 2); g.lineTo(w, i * 2 - 27); g.stroke();
    }
    g.fillStyle = '#def3a7'; g.fillRect(63, 0, 2, h);
  });
  const leaves = surface({ side: T.DoubleSide, map: leafMap, roughness: 0.49 });
  function blade(droop) {
    const g = new T.PlaneGeometry(1, 1, 2, 12), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) + 0.5, edge = p.getX(i);
      const width = Math.sin(Math.PI * t) ** 0.68;
      p.setXYZ(i, edge * width * range(0.72, 1.15), t * (1 - droop * t) + Math.abs(edge) * width * 0.1, t);
    }
    g.computeVertexNormals();
    return g;
  }
  const blades = [blade(1.14), blade(0.42), blade(0.86)];
  function bromeliad(x, y, z, r, count = 13) {
    for (let i = 0; i < count; i++) {
      const length = r * range(0.55, 1.23);
      part(pick(blades), [x, y, z], [length * 0.43, length, length],
        pick([0x286641, 0x60a639, 0x1c6442, 0xb4cc37, 0x438b35]), leaves, [range(-0.5, 0.3), i * 2.4, range(-0.48, 0.48)]);
    }
  }
  for (let i = 0; i < 155; i++) {
    const angle = i * 2.4, dist = range(7, 32);
    const x = Math.sin(angle) * dist, z = Math.cos(angle) * dist;
    if (Math.abs(x) < 3 && z > -13) continue;
    const r = range(0.22, 0.94), h = range(9, 23);
    const dx = x + range(-2, 2), dz = z + range(-2, 2);
    rod([x, -1, z], [dx, h, dz], r, 0x725e45, bark, r * 0.53);
    for (let j = 0; j < 5; j++) {
      const a = j * 1.26;
      const tip = [dx + Math.cos(a) * 3.5, h + range(-1, 1), dz + Math.sin(a) * 3.5];
      rod([dx, h - 4, dz], tip, r * 0.42, 0x534635, bark, 0.075, 6);
      part(rock, tip, [3.8, 1.65, 3.6], pick([0x274923, 0x365826, 0x4d712d]));
    }
    if (dist > 16) continue;
    for (let j = 0; j < 5; j++) {
      const vx = Math.cos(j * 1.26), vz = Math.sin(j * 1.26);
      rod([x, 3, z], [x + vx * 2, -0.38, z + vz * 2], r * 0.62, 0x796344, bark, 0.12, 6);
      const y = range(2, 9);
      bromeliad(x + vx * r, y, z + vz * r, range(0.56, 1.65), 8);
      tube([[dx + vx * 2, h, dz], [x + vx * 2.5, y + 2, z], [x + vx * 2.2, y, z + 0.2],
        [x + vx * 1.4, y - 0.6, z], [x, y + 1, z]], range(0.021, 0.068), 0x344624);
    }
  }
  for (let i = 0; i < 620; i++) {
    const x = range(2.2, 18) * pick([-1, 1]), z = range(-16, 17);
    const y = range(-0.82, -0.25);
    boulder(x, y, z, range(0.4, 1.52));
    bromeliad(x, y + 0.54, z, range(0.58, 2.1), 9);
    if (i % 4 === 0) {
      rod([x, y, z], [x, y + 1.7, z], 0.019, 0x689421);
      for (let f = 0; f < 7; f++) {
        ball([x, y + 1.38 + f * 0.064, z], [0.145, 0.046, 0.048], f > 4 ? 0xffa315 : 0xe03a0c,
          s.matte, [0, f * 2.4, f % 2 ? 0.54 : -0.54], 7);
      }
    }
  }
  for (let i = 0; i < 98; i++) {
    const x = range(-13, 13), y = range(-1, 6) + Math.abs(x) * 0.34;
    boulder(x, y, -13.5 - y * 0.35 + rand(), range(1.6, 3.6));
    bromeliad(x, y + 1, -11.7 - y * 0.35, 2);
  }
  // A rocky lip at the head of the falls, visible from the pool.
  for (let i = -4; i <= 4; i++) {
    boulder(i, 6.86, -12.59, 1.59);
    bromeliad(i, 7.86, -12.42, 1.17, 7);
  }
  // Waterfall, spray and expanding ripples in the plunge pool.
  const falls = basic({ transparent: true, opacity: 0.73, depthWrite: false,
    map: paint(256, 512, (g, w, h) => {
      for (let i = 0; i < 1800; i++) {
        g.fillStyle = pick(['#e9ffff36', '#ffffff89', '#81bbbc55']);
        const x = rand() * w, y = rand() * h;
        g.fillRect(x, y, 2, 86); g.fillRect(x, y - h, 2, 86);
      }
    }) });
  for (let i = 0; i < 23; i++) {
    const x = range(-2.1, 2.2), z = range(-10.5, -9.95);
    panel([x, 3.68, z], range(0.17, 0.62), 8.6, lit(0xddfffb, 1.54), falls, [-0.16, 0, 0]);
    haze([x, 0.12, z + 1.2], range(2, 5), 0xb4f8ee, 0.21);
  }
  const water = surface({ roughness: 0.21, map: paint(512, 512, (g, w, h) => {
    g.fillStyle = '#226964'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 7800; i++) {
      g.fillStyle = pick(['#69b8a835', '#052f3666', '#fffed51c']);
      g.fillRect(rand() * w, rand() * h, range(4, 25), range(0.5, 3));
    }
  }) });
  water.map.repeat.set(5, 8);
  box([0, -0.33, 0], [65, 0.2, 65], 0xffffff, water);
  for (let i = 0; i < 60; i++) {
    s.ring([range(-4, 4), -0.221, range(-10, 9)], range(0.06, 0.75), 0.006, 0x529b87, s.glow, [Math.PI / 2, 0, 0], 24);
  }
  for (let j = -19; j <= 38; j++) {
    const z = j * 0.265;
    box([0, -0.055, z], [range(1.9, 2.09), 0.11, 0.249], pick([0x91633c, 0xb38355, 0x956d48]), bark, range(-0.01, 0.01));
    for (const x of [-0.77, 0.77]) ball([x, 0, z], [0.024, 0.012, 0.024], 0x4c4736, s.metal, 0, 7);
  }
  for (const x of [-0.89, 0.89]) for (let z = -5; z < 10; z += 2.5) {
    rod([x, -0.6, z], [x, 1.06, z], 0.077, 0x815e37, bark);
    for (const y of [0.48, 0.92]) {
      tube([[x, y, z], [x, y - 0.14, z + 1.25], [x, y, z + 2.5]], 0.029, 0xb39761);
      for (let i = -1; i <= 1; i++) s.ring([x, y + i * 0.034, z], 0.08, 0.02, 0xb39761, s.matte, [Math.PI / 2, 0, 0], 12);
    }
    shadow(x, z, 0.35, 0.35);
  }
  // Shafts from the break in the canopy.
  const rays = basic({ transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide,
    map: paint(128, 256, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, w, 0);
      for (const [t, a] of [[0, 0], [0.45, 0.082], [1, 0]]) grad.addColorStop(t, 'rgba(255,255,210,' + a + ')');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
    }) });
  for (let j = 0; j < 22; j++) panel([range(-4, 5), 7, range(-8, 2)], range(0.35, 2), 24, 0xfff4b2, rays, [0, 0.4, -0.48]);
  haze([4, 8, -9], 20, 0xfff3b2, 0.64);
  s.flush();
  const motes = new T.Group();
  scene.add(motes);
  for (let i = 0; i < 360; i++) ball([range(-8, 8), range(0.25, 8), range(-8, 8)],
    [0.011, 0.011, 0.011], lit(0xffeb88, 2.4), s.glow, 0, 4);
  s.flush(motes);
  // Move only the UVs. Changing texture offsets would resend both canvases on every tick.
  function scrolling(material, axis) {
    const uv = scene.children.find(o => o.material === material).geometry.attributes.uv;
    const base = uv.array.slice();
    return offset => {
      for (let i = axis; i < base.length; i += 2) uv.array[i] = base[i] + offset;
      uv.needsUpdate = true;
    };
  }
  const cascade = scrolling(falls, 1), current = scrolling(water, 0);
  return t => {
    cascade(t * 0.91 % 1);
    current(t * 0.013 % 1 / water.map.repeat.x);
    motes.position.set(Math.sin(t * 0.37) * 0.46, Math.sin(t * 0.68) * 0.2, Math.cos(t * 0.35) * 0.4);
  };
}
