import * as T from 'three';
import { paint, lit, tau, radial } from './studio.js';

export const title = 'Sublevel 02', seed = 909, size = [18, 8, 24], strength = 0.48, exposure = 1.12;
export const views = {
  floor: [[0, 1.66, 6.3], [0, 2.66, -7], 65],
  decks: [[1.1, 2.45, -9.3], [-0.2, 1.5, 0], 73],
  side: [[-6.4, 1.7, 0], [1, 2.43, -7], 70],
};

const beat = 60 / 128;
export function sound() {
  const data = new Float32Array(24000 * beat * 32);
  let prev = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / 24000, step = Math.floor(t / beat), f = (t % beat) / beat;
    const kick = Math.sin(tau * (48 * f * beat + 2.5 * (1 - Math.exp(-37 * f)))) * Math.exp(-5.6 * f);
    const noise = Math.random() * 2 - 1, high = noise - prev;
    prev = noise;
    const hat = high * Math.exp(-15 * ((f + 0.5) % 1));
    const clap = step % 2 ? noise * Math.exp(-12 * f) * (0.6 + 0.4 * Math.cos(138 * f)) : 0;
    const j = Math.floor(t / beat * 4);
    const hz = 55 * 2 ** ([0, 0, 12, 7, 0, 3, 0, 10, 0, 0, 12, 7, 0, 10, 7, 3][j % 16] / 12);
    const u = f * 4 % 1, phase = tau * hz * u * beat / 4;
    const bass = Math.sin(phase + 0.74 * Math.sin(phase * 2)) * Math.sin(u * Math.PI) * (1 - Math.exp(-4 * f));
    const echo = Math.sin(phase * 4) * Math.sin(u * Math.PI) ** 3 * (step % 8 >= 5 ? 0.087 : 0.035);
    data[i] = Math.tanh(1.3 * kick + 0.43 * bass + 0.16 * hat + 0.39 * clap + echo);
  }
  return data;
}

export function build(s) {
  const { scene, rand, range, pick, box, ball, rod, ring, panel, point, haze, group, metal, glow, basic, surface } = s;
  const pink = 0xff156b, cyan = 0x00deff, violet = 0x7733ff, iron = 0x292733;
  scene.background = new T.Color(0x060315);
  scene.fog = new T.FogExp2(0x130927, 0.038);
  scene.add(new T.HemisphereLight(0xb9b2ff, 0x2f1656, 0.46));
  const concrete = paint(512, 512, (g, w, h) => {
    g.fillStyle = '#79717b'; g.fillRect(0, 0, w, h);
    for (let j = 0; j < 48000; j++) {
      g.fillStyle = pick(['#190d2459', '#cdcce445', '#291a3044']);
      g.fillRect(rand() * w, rand() * h, range(0.5, 3), range(1, j % 20 ? 4 : 39));
    }
    g.strokeStyle = '#16131c'; g.lineWidth = 4; g.strokeRect(0, 0, w, h);
  });
  const wall = surface({ map: concrete, roughness: 0.74 });
  const floor = surface({ map: concrete, roughness: 0.24, metalness: 0.32 });
  for (let x = -8; x <= 8; x += 2) for (let z = -11; z <= 11; z += 2)
    box([x, -0.08, z], [2, 0.16, 2], 0x9995ac, floor);
  box([0, 7.62, 0], [18, 0.18, 24], iron);
  for (const z of [-11.9, 11.9]) for (let x = -8; x <= 8; x += 2) {
    if (z < 0 || x !== 0) box([x, 3.8, z], [2, 7.6, 0.2], 0xc5b3c3, wall);
  }
  const poster = basic({ map: paint(256, 384, (g, w, h) => {
    g.fillStyle = '#14091e'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#f23672'; g.lineWidth = 4;
    for (let j = 0; j < 23; j++) {
      g.beginPath(); g.ellipse(128, 166, 100, 36, j * 0.12, 0, tau); g.stroke();
    }
    g.fillStyle = '#eee8ff'; g.font = 'bold 34px sans-serif';
    g.fillText('SUBLEVEL', 18, 44); g.font = 'bold 76px sans-serif'; g.fillText('02', 18, 353);
  }) });
  const streak = basic({ map: radial([[0, 1], [0.21, 0.32], [1, 0]]),
    transparent: true, depthWrite: false, blending: T.AdditiveBlending, opacity: 0.36 });
  const lights = [];
  for (const side of [-1, 1]) {
    const col = side < 0 ? cyan : pink;
    for (let i = 0; i < 8; i++) {
      const z = i * 3 - 10.5;
      box([side * 8.93, 3.8, z], [0.14, 7.6, 3], 0xb9abbd, wall);
      box([side * 7, 3.7, z], [0.66, 7.4, 0.7], 0xbfb6ab, wall);
      for (let j = 0; j < 5; j++) box([side * 7, 0.44 + j * 0.17, z + 0.359],
        [0.63, 0.09, 0.012], j % 2 ? 0xf5a735 : 0x111019);
      panel([side * 7, 2.02, z + 0.361], 0.61, 0.94, 0xffffff, poster);
      box([side * 6.65, 3.43, z], [0.045, 4.85, 0.044], lit(col, 3.5), glow);
      box([side * 6.53, 0.026, z], [0.045, 0.036, 2.86], lit(col, 2), glow);
      panel([side * 5.78, 0.011, z], 4.8, 2.5, col, streak, [-Math.PI / 2, 0, 0]);
      if (i % 2) point([side * 5.96, 2.65, z], col, 22, 6);
      for (const h of [6.27, 6.74]) rod([0, h, z], [side * 8.82, h, z], 0.061, 0x646172, metal);
      for (let j = 0; j < 14; j++) {
        rod([side * j * 0.6, 6.27, z], [side * (j + 1) * 0.6, 6.74, z], 0.029, 0x827e82, metal);
      }
    }
    for (let j = 0; j < 5; j++) rod([side * (4 + j * 0.5), 7, -11.85], [side * (4 + j * 0.5), 7, 11.85], 0.17, iron, metal);
    // Stacks of bass cabinets with recessed drivers and grille bolts.
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
      const x = side * (3.74 + j * 1.09), y = 0.75 + i * 1.32;
      box([x, y, -8.72], [1.05, 1.28, 1.15], 0x191623, wall);
      ring([x, y, -8.111], 0.414, 0.037, 0x54495d, metal);
      ball([x, y, -8.14], [0.392, 0.392, 0.064], 0x0e0c13);
      ball([x, y, -8.09], [0.166, 0.166, 0.056], 0x383044, metal);
      for (const d of [-1, 1]) box([x + d * 0.46, y, -8.122], [0.017, 1.23, 0.032], 0x84749b, metal);
      box([x, y + 0.53, -8.12], [0.24, 0.03, 0.01], col, glow);
    }
    lights.push(point([side * 2.9, 2.8, -7.24], col, 75, 10));
    haze([side * 2, 2.5, -7.25], 10, col, 0.4);
    for (let k = 0; k < 4; k++) {
      const x = side * (k + 0.5);
      panel([x, 0.012, -3], 1.63, 14, col, streak, [-Math.PI / 2, 0, 0]);
    }
  }
  box([0, 0.26, -9.44], [11.6, 0.52, 4.9], iron);
  box([0, 1.08, -8], [5.65, 1.12, 1.15], 0x080713);
  for (let i = 0; i < 82; i++) {
    const x = (i - 40.5) * 0.067;
    box([x, 1.07, -7.41], [0.026, 0.22 + 0.69 * rand(), 0.028], lit(x < 0 ? cyan : pink, 2.6), glow);
  }
  for (let i = -1; i <= 1; i++) {
    box([i, 1.69, -8], [0.96, 0.13, 0.78], iron, metal);
    if (i) ring([i, 1.766, -8], 0.27, 0.014, cyan, glow, [Math.PI / 2, 0, 0]);
    for (let j = 0; j < 12; j++) for (let k = 0; k < (i ? 1 : 6); k++) {
      box([i + j * 0.072 - 0.39, 1.78, -8.32 + k * 0.108], [0.033, 0.049, 0.034], pick([pink, cyan, 0xffffff]), glow);
    }
  }
  // A cut neon iris behind the booth.
  const iris = basic();
  for (let j = 0; j < 9; j++) {
    const r = 0.83 + j * 0.265;
    for (let i = 0; i < 3; i++) {
      const arc = new T.TorusGeometry(r, j % 3 ? 0.018 : 0.052, 6, 54, 1.86);
      s.part(arc, [0, 3.63, -10.85 + j * 0.13], [1, 1, 1], lit(j % 3 ? violet : i ? pink : cyan, 5),
        iris, [0, 0, j * 0.37 + i * tau / 3]);
    }
  }
  s.flush();
  const beams = [], dancers = [];
  for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
    const pivot = new T.Group(), color = side < 0 ? cyan : pink;
    pivot.position.set(side * (1.52 + i * 1.18), 6.17, -7.5);
    scene.add(pivot);
    box([0, 0, 0], [0.42, 0.29, 0.41], iron);
    ball([0, 0, 0.18], [0.14, 0.14, 0.1], lit(color, 6), glow);
    const cone = basic({ transparent: true, opacity: 0.039, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide });
    rod([0, 0, 0.2], [0, 0, 20], 0.091, color, cone, 0.99, 16);
    rod([0, 0, 0], [0, 0, 20], 0.012, lit(color, 3.2), glow, 0.02, 5);
    s.flush(pivot);
    beams.push({ pivot, i, side });
  }

  function dancer(dj) {
    const skin = pick([0xb67f6d, 0x673c31, 0xd49b80, 0x83524a]);
    const shirt = pick([0x161320, 0x373041, 0x0f0e11, 0x351429, 0x1b1647]);
    const trim = pick([pink, cyan, violet]);
    ball([0, 1.61, 0], [0.115, 0.15, 0.126], skin);
    const hair = pick([0x160f18, 0x21151b, 0x6c3721, 0x0c0c16]);
    ball([0, 1.68, -0.025], [0.126, 0.108, 0.131], hair);
    if (rand() < 0.36) ball([0, 1.52, -0.104], [0.133, 0.227, 0.066], hair);
    if (rand() < 0.24) ball([0, 1.77, -0.064], [0.079, 0.08, 0.082], hair);
    for (const d of [-1, 1]) {
      ball([d * 0.046, 1.622, 0.118], [0.051, 0.033, 0.014], 0x110d1d, metal);
      ball([d * 0.109, 1.6, 0], [0.02, 0.038, 0.018], skin);
    }
    if (!dj) s.shadow(0, 0, 1.05, 0.84, 0.021);
    rod([0, 1.36, 0], [0, 1.51, 0], 0.074, skin);
    ball([0, 1.15, 0], [0.225, 0.355, 0.143], shirt);
    for (const d of [-1, 1]) {
      const foot = [d * 0.18, 0.055, d * 0.12], knee = [d * 0.16, 0.49, 0.085];
      rod([d * 0.094, 0.95, 0], knee, 0.113, iron, s.matte, 0.086);
      rod(knee, foot, 0.086, iron, s.matte, 0.067);
      ball(foot, [0.084, 0.065, 0.143], 0x241e28);
      ball([foot[0], 0.027, foot[2] + 0.012], [0.089, 0.027, 0.154], 0x6b6576);
      const up = !dj && rand() < 0.38;
      const elbow = [d * range(0.32, 0.47), up ? 1.57 : 1.07, 0.08];
      const wrist = [d * range(0.23, 0.44), dj ? 1.24 : up ? 1.87 : range(1.12, 1.36), dj ? 0.43 : 0.28];
      rod([d * 0.14, 1.36, 0], elbow, 0.092, shirt, s.matte, 0.065);
      rod(elbow, wrist, 0.065, skin, s.matte, 0.042);
      ball(wrist, [0.053, 0.076, 0.053], skin);
      if (dj || rand() < 0.35) ring(wrist, 0.052, 0.012, trim, glow, [Math.PI / 2, 0, 0], 12);
      if (dj) ball([d * 0.12, 1.62, 0], [0.044, 0.077, 0.078], cyan, glow);
    }
  }
  for (let j = 0; j < 7; j++) {
    const crowd = new T.Group();
    scene.add(crowd);
    if (!j) group([0, 0.52, -8.86], 0, () => dancer(true));
    else for (let i = 0; i < 7; i++) {
      const x = (j % 2 ? -1 : 1) * (1.14 + Math.floor((j - 1) / 2) * 1.45 + range(-0.4, 0.4));
      group([x, 0, -5.6 + i * 1.86 + rand()], Math.PI + range(-0.62, 0.62), () => dancer(false));
    }
    s.flush(crowd);
    dancers.push(crowd);
  }
  return t => {
    const pulse = Math.exp(-4.5 * (t / beat % 1));
    iris.color.setScalar(0.48 + 0.52 * pulse);
    for (const light of lights) light.intensity = 54 + pulse * 52;
    for (const { pivot, i, side } of beams) {
      pivot.rotation.set(0.31 + Math.cos(t * 0.83 + i) * 0.14, side * (-0.5 + i * 0.19 + 0.25 * Math.sin(t * 1.26 + i * 0.47)), 0, 'YXZ');
    }
    dancers.forEach((crowd, j) => {
      crowd.scale.y = 0.985 + 0.033 * Math.sin(t * tau / beat + j * 0.54);
      crowd.position.x = Math.sin(t * Math.PI / beat + j) * 0.093;
    });
  };
}
