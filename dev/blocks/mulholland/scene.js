import * as T from 'three';
import { paint, lit, tau } from './studio.js';
import { ambience } from './sound.js';

export const title = 'Mulholland Drive', seed = 405, size = [24, 14, 16], exposure = 1.03, strength = 0.31;
export const views = {
  turnout: [[0, 1.69, 2.1], [0, 1.59, -10], 63],
  valley: [[-0.8, 1.63, -5.77], [-1, -7, -39], 56],
  shoulder: [[8.87, 1.6, 1.24], [0, 1, -3.68], 65],
};

export const sound = () => ambience(0.32, t => {
  const pass = Math.exp(-((t - 6.4) ** 2) * 0.81);
  return pass * (0.079 * Math.sin(tau * (119 * t - 2.5 * t * t)) + 0.04 * (Math.random() - 0.5));
});

function valley(s) {
  const { rand, range, pick, box, ball, rod, glow, basic, panel, haze, scene } = s;
  s.sky([[0, '#060523'], [0.27, '#20205a'], [0.403, '#5e477b'], [0.445, '#ae597c'],
    [0.472, '#ff8457'], [0.5, '#ffc169'], [0.544, '#7c465b'], [1, '#201538']], 680);
  ball([-128, 16, -326], [12, 12, 12], lit(0xffcc74, 4), basic({ fog: false }), 0, 48);
  haze([-128, 16, -310], 162, 0xff6b31, 0.79);
  for (let i = 0; i < 270; i++) {
    const a = rand() * tau, r = range(0.13, 0.45);
    ball([360 * Math.cos(a), range(100, 360), 360 * Math.sin(a)], [r, r, r], 0xd8cbfe, glow, 0, 4);
  }
  // Backlit ridges. Each successive row is higher and more washed out.
  for (const [z, level, color] of [[-305, -3, 0xbe6268], [-233, -10, 0x834d67], [-174, -12, 0x573c5b]]) {
    const path = new T.Shape();
    path.moveTo(-450, -110);
    let y = 0;
    for (let x = -450; x <= 450; x += 2) {
      y = 0.82 * y + range(-1.33, 1.33);
      path.lineTo(x, level + y + Math.sin(x * 0.047 + z) * 4 + Math.sin(x * 0.11) * 1.41);
    }
    path.lineTo(450, -110);
    s.part(new T.ShapeGeometry(path), [0, 0, z], [1, 1, 1], color, glow);
  }
  // Compressed scale in the distance. A grid of city blocks beneath the downtown cluster.
  box([0, -24, -89], [448, 0.5, 168], 0x23182f, glow);
  const amber = 0xff973b, ice = 0xaacaff;
  const roads = paint(2048, 2048, (g, w, h) => {
    g.fillStyle = '#21182c'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 36000; i++) {
      g.fillStyle = pick(['#ff9e46', '#ffbc6b', '#fffacb', '#d8daff', '#3e2a43']);
      g.globalAlpha = range(0.28, 1);
      g.fillRect(rand() * w, rand() * h, range(1.2, 3.1), range(1.2, 3.1));
    }
    for (let i = 0; i < 48; i++) {
      g.fillStyle = pick(['#ff8537', '#ffa33d', '#ffdd8c']); g.globalAlpha = range(0.22, 0.69);
      g.fillRect(i * 43, 0, i % 4 ? 1 : 4, h);
      g.fillRect(0, i * 43, w, i % 5 ? 1.4 : 4);
      for (let j = 0; j < 300; j++) {
        g.fillStyle = pick(['#ffac5e', '#fffdd2']); g.globalAlpha = 0.92;
        g.fillRect(i * 43, rand() * h, 1.7, 2.7);
        g.fillRect(rand() * w, i * 43, 2.7, 1.7);
      }
    }
  });
  roads.repeat.set(2, 1);
  panel([0, -23.72, -89], 440, 166, lit(0xffffff, 2.3), basic({ map: roads }), [-Math.PI / 2, 0, 0]);
  for (let j = 0; j < 4200; j++) {
    const x = range(-158, 158), z = range(-168, -12), h = range(0.07, 0.63);
    box([x, -23.7 + h / 2, z], [0.5, h, 0.53], pick([0x2d2136, 0x211c32, 0x1b1727]), glow);
    box([x, -23.68 + h, z], [0.13, 0.11, 0.14], lit(pick([ice, amber, 0xffcc78]), range(1, 5)), glow);
  }
  for (let j = 0; j < 90; j++) {
    const x = range(2, 49), z = range(-130, -91), w = range(1.2, 3.2);
    const h = j === 0 ? 27 : range(3, 19) * Math.exp(-Math.abs(26 - x) / 33) + 2;
    box([x, -23.5 + h / 2, z], [w, h, w], 0x231d32, glow);
    for (let y = 0.4; y < h; y += 0.51) for (let k = 0; k < 5; k++) if (rand() < 0.46) {
      box([x + (k - 2) * w / 5, y - 23.55, z + w / 2], [w * 0.12, 0.16, 0.03], lit(pick([ice, amber, 0xffe5aa]), 1.35), glow);
    }
    if (h > 11) {
      box([x, h - 23.43, z], [w, 0.11, w], lit(pick([ice, amber]), 2), glow);
      rod([x, h - 23.5, z], [x, h - 21.3, z], 0.072, 0x272036, glow);
      ball([x, h - 21.3, z], [0.14, 0.14, 0.14], lit(0xff2015, 8), glow, 0, 6);
    }
  }
  const lane = (x, side) => [x, -22.74, -55 + Math.cos(x * 0.066) * 6 - x * 0.19 + side * 0.22];
  const way = Array.from({ length: 80 }, (_, i) => lane(i * 3 - 120, 0));
  s.tube(way, 0.41, 0x312236, glow);
  const cars = [];
  for (const d of [-1, 1]) {
    for (let j = -110; j < 110; j += 1.48) {
      const [x, y, z] = lane(j, d);
      box([x, y + 0.42, z], [0.91, 0.05, 0.048], lit(amber, 2), glow);
    }
    s.flush();
    const stream = new T.Group();
    scene.add(stream);
    for (let i = 0; i < 122; i++) box([0, 0, 0], [0.34, 0.12, 0.13], lit(d < 0 ? 0xff3211 : 0xffeda5, 5), glow);
    s.flush(stream);
    const p = stream.children[0].geometry.attributes.position;
    const local = p.array.slice();
    stream.children[0].frustumCulled = false;
    const offsets = Array.from({ length: 122 }, () => range(0, 220));
    cars.push(t => {
      for (let i = 0; i < offsets.length; i++) {
        const [x, y, z] = lane((offsets[i] + 220 + (d * t * 3.4) % 220) % 220 - 110, d);
        for (let j = 0; j < 24; j++) {
          const k = i * 24 + j;
          p.setXYZ(k, x + local[3 * k], y + 0.51 + local[3 * k + 1], z + local[3 * k + 2]);
        }
      }
      p.needsUpdate = true;
    });
  }
  cars.forEach(update => update(0));
  return t => cars.forEach(update => update(t));
}

export function build(s) {
  const { scene, box, ball, ring, rod, panel, rand, range, pick, group, shadow, haze, point, glow, basic, surface, metal } = s;
  scene.fog = new T.FogExp2(0x784666, 0.002);
  scene.add(new T.HemisphereLight(0xffcba0, 0x755275, 0.88));
  const drive = valley(s);
  const sun = new T.DirectionalLight(0xff9850, 1.77);
  sun.position.set(-6, 3, -9); scene.add(sun);
  const rock = new T.DodecahedronGeometry(1);
  for (let i = 0; i < 260; i++) {
    const x = range(-68, 68), z = range(-38, -9);
    const y = -24 + Math.min(26, Math.abs(x) * 0.61) + Math.sin(x * 0.32) * 2;
    if (Math.abs(x) < 0.69 * -z + 6) continue;
    s.part(rock, [x, y - 12, z], [range(4, 12), 13, 9], pick([0x211a2a, 0x302039, 0x251d32]), glow);
  }
  // Scrub and steep banks on the inland side of the road.
  for (let i = 0; i < 170; i++) {
    const x = range(-65, 65), z = range(16, 46);
    s.part(rock, [x, -3, z], [range(5, 11), (z - 8) * range(0.36, 0.74), 5],
      pick([0x372438, 0x322033, 0x4c3641]));
  }
  const asphalt = surface({ map: paint(512, 512, (g, w, h) => {
    g.fillStyle = '#716773'; g.fillRect(0, 0, w, h);
    for (let j = 0; j < 76000; j++) {
      g.fillStyle = pick(['#08041866', '#cac0bd5a', '#08041187']);
      g.fillRect(rand() * w, rand() * h, rand() * 2.2, rand() * 2);
    }
  }) });
  asphalt.map.repeat.set(34, 4);
  box([0, -0.18, 1.67], [200, 0.36, 18], 0x8d8393, asphalt);
  for (const z of [3.46, 6.3, 6.48, 9.32]) box([0, 0.006, z], [200, 0.01, 0.1], z < 4 || z > 9 ? 0xd6c6ae : 0xffa224);
  for (let x = -24; x < 24; x += 1.5) {
    box([x, 0.4, -6.57], [0.14, 0.81, 0.17], 0x57443a);
    box([x, 0.69, -6.44], [0.096, 0.126, 0.024], lit(0xffad3e, 1.85), glow);
    for (const y of [0.54, 0.77]) box([x + 0.75, y, -6.51], [1.5, 0.13, 0.11], 0x948b83, metal);
  }
  function palm(x, z, h, lean) {
    const at = t => [x + lean * t ** 1.5, t * h, z + t * 0.4];
    for (let i = 0; i < 32; i++) rod(at(i / 32), at((i + 1) / 32), 0.26 - 0.003 * i, 0x322132, s.matte, 0.234 - 0.003 * i);
    group(at(1), 0, () => {
      ball([0, -0.5, 0], [0.53, 0.96, 0.56], 0x211323);
      for (let i = 0; i < 18; i++) group([0, 0, 0], i * 2.4, () => {
        const length = range(2.4, 3.9), slope = range(-0.15, 1);
        const stem = t => [t * length, length * t * (slope - 0.9 * t), 0];
        s.tube([stem(0), stem(0.5), stem(1)], 0.034, 0x231b21);
        for (let k = 1; k <= 24; k++) {
          const t = k / 25, [x, y] = stem(t);
          for (const d of [-1, 1]) {
            const w = Math.sin(Math.PI * t) ** 0.53 * range(0.39, 0.74);
            rod([x, y, 0], [x + 0.31, y - w, w * d * 0.63], 0.086, pick([0x241829, 0x262425, 0x382838]), s.matte, 0, 4);
          }
        }
      });
    });
  }
  palm(-9.1, -5.7, 8.1, 0.96); palm(8.05, -6, 9.7, -1.28); palm(10.21, -4, 6.7, -1.3);
  for (let i = 0; i < 380; i++) {
    const x = range(-24, 24), z = i < 210 ? range(-7.6, -6.89) : range(10.12, 15);
    const h = range(0.09, 0.38) * (Math.abs(x) > 6 ? 2.6 : 1);
    s.part(rock, [x, 0, z], [h * 0.77, h, h * 0.73], pick([0x302425, 0x47353c, 0x3f3941]));
    for (let k = 0; k < 9; k++) rod([x, 0, z], [x + range(-0.59, 0.59), h * range(0.9, 1.94), z + rand() * 0.5], 0.073, 0x665037, s.matte, 0, 4);
  }
  // Street blade with reflective type and an amber cobra-head streetlight.
  const sign = basic({ map: paint(1024, 192, (g, w, h) => {
    g.fillStyle = '#07543f'; g.fillRect(0, 0, w, h);
    g.lineWidth = 7; g.strokeStyle = '#e0eedb'; g.strokeRect(7, 7, w - 14, h - 14);
    g.fillStyle = '#ffffea'; g.font = 'bold 122px sans-serif'; g.fillText('Mulholland', 44, 139, 748);
    g.font = 'bold 79px sans-serif'; g.fillText('Dr', 862, 104);
  }) });
  rod([5.65, 0, -4.67], [5.65, 4.69, -4.67], 0.072, 0x776c66, metal);
  box([5.65, 3.21, -4.57], [2.72, 0.51, 0.086], 0x575455);
  panel([5.65, 3.21, -4.518], 2.72, 0.51, 0xffffff, sign);
  s.tube([[5.65, 4.62, -4.67], [5.46, 5.12, -4.57], [4.08, 5.26, -4.16]], 0.057, 0x776c66, metal);
  ball([4.02, 5.22, -4.16], [0.48, 0.13, 0.22], 0x675956);
  ball([4.02, 5.14, -4.16], [0.32, 0.072, 0.16], lit(0xffb250, 8), glow);
  point([4.02, 4.87, -4.16], 0xff9329, 61, 10); haze([4, 5.1, -4], 3.7, 0xff8c2d, 0.72);
  // Parked fastback. The deck, sloped rear glass and wheel rims face the turnout.
  group([-4.45, 0, -2.36], 0.88, () => {
    shadow(0, 0, 3.7, 6.55);
    const red = 0x95232e, rubber = 0x13111b, glass = 0x241e32;
    box([0, 0.49, 0], [1.9, 0.42, 4.44], red, metal);
    box([0, 0.76, 0], [1.86, 0.22, 4.29], red, metal);
    box([0, 1.062, 0.19], [1.68, 0.47, 1.91], glass, metal);
    box([0, 1.314, 0.22], [1.63, 0.077, 1.96], red, metal);
    for (const d of [-1, 1]) {
      box([0, 1.065, 0.18 + d * 1.24], [1.69, 0.054, 0.8], glass, metal, [d * 0.66, 0, 0]);
      box([d * 0.843, 1.062, 0.39], [0.043, 0.51, 0.087], rubber);
      box([d * 0.59, 0.69, 2.227], [0.66, 0.175, 0.04], lit(0xff1011, 5), glow);
      box([d * 0.62, 0.71, -2.225], [0.57, 0.19, 0.05], lit(0xffcf7e, 2), glow);
      point([d * 0.59, 0.48, 2.48], 0xff1207, 2.2, 2.28);
      haze([d * 0.59, 0.67, 2.32], 1.7, 0xff1105, 0.74);
      for (const z of [-1.42, 1.41]) {
        rod([d * 0.75, 0.345, z], [d * 1, 0.345, z], 0.345, rubber, s.matte, 0.345, 28);
        ring([d * 1.006, 0.345, z], 0.214, 0.027, 0xa9a6aa, metal, Math.PI / 2, 28);
        for (let j = 0; j < 8; j++) rod([d * 1.01, 0.345, z], [d * 1.01, 0.345 + 0.21 * Math.cos(j * 0.785), z + 0.21 * Math.sin(j * 0.785)], 0.023, 0x9b8c82, metal);
      }
    }
    box([0, 0.47, 2.23], [1.91, 0.105, 0.12], 0x8c8a87, metal);
    box([0, 0.65, 2.25], [0.37, 0.14, 0.02], 0xf0d9bd);
  });
  return drive;
}
