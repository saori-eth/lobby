import * as T from 'three';
import { paint, lit, tau } from './studio.js';
import { ambience } from './sound.js';

export const title = 'Midtown after dark', seed = 4242, size = [16, 6, 12], exposure = 1.08, strength = 0.31;
export const views = {
  lounge: [[2.6, 1.55, 4.85], [-0.7, 1.65, -3.3], 59],
  midtown: [[-0.6, 1.62, -4.35], [-4, 2.3, -35], 64],
  hearth: [[-3, 1.52, -3.6], [4, 1.23, 2], 62],
};
export const sound = () => ambience(0.15, t =>
  0.022 * Math.sin(tau * 60 * t) + 0.018 * Math.sin(tau * 388 * t) * Math.exp(-((t - 7) ** 2) * 5));

function manhattan(s) {
  const { box, rod, ball, glow, rand, range, pick, basic, haze } = s;
  s.sky([[0, '#020414'], [0.34, '#0b1940'], [0.455, '#3b5184'], [0.5, '#bb7982'], [0.55, '#283452'], [1, '#0c101e']], 470);
  const windows = Array.from({ length: 6 }, () => basic({ map: paint(256, 1024, (g, w, h) => {
    g.fillStyle = pick(['#0d162a', '#0b1023', '#161932', '#1b2338']); g.fillRect(0, 0, w, h);
    const cols = pick([7, 10, 14]), dx = w / cols;
    for (let y = 0; y < h; y += 16) {
      const bright = rand() < 0.22;
      for (let x = 0; x < w - 1; x += dx) {
        g.fillStyle = pick(['#ffe1ab', '#aac7ea', '#ffb660', '#f4efcb']);
        g.globalAlpha = rand() < (bright ? 0.84 : 0.3) ? range(0.42, 1) : 0.045;
        g.fillRect(x + 2, y, dx - 4, 10);
        g.fillStyle = '#01071a'; g.fillRect(x + dx / 2, y, 1, 10);
      }
    }
  }) }));
  function tower(x, z, w, y, c) {
    box([x, (y - 64) / 2, z], [w, y + 64, w], lit(c, 1.9), pick(windows));
    box([x, y, z], [w + 0.15, 0.32, w + 0.15], 0x101625, glow);
    box([x, y + 0.62, z], [0.67 * w, 1.05, 0.52 * w], 0x212639, glow);
    if (rand() < 0.47) ball([x, y + 1.33, z], [0.14, 0.14, 0.14], lit(0xff2712, 6), glow, 0, 6);
  }
  for (let row = 0; row < 14; row++) {
    const radius = 23 + row * 17;
    for (let i = 0; i < radius * 0.34; i++) {
      const a = i * tau / Math.floor(radius * 0.34) + row;
      const x = Math.sin(a) * radius, z = Math.cos(a) * radius;
      if (z < 0 && Math.abs(x / z - 0.109) < 0.16 && row < 5) continue;
      tower(x, z, range(6, 14), range(-24, row < 2 ? -2 : 24), pick([0xfff5ea, 0xd0e7ff, 0x939aae]));
    }
  }
  // The setbacks, illuminated crown and mooring mast of the Empire State Building.
  const x = -8, z = -73;
  tower(x, z, 14, 7, 0xffc386);
  tower(x, z, 10, 15, 0xffcb9c);
  for (let i = 0; i < 4; i++) {
    const w = 8.8 - i * 1.52;
    box([x, 16 + 1.78 * i, z], [w, 1.8, w], lit(0xffcc89, 1.6), glow);
    for (let j = -4; j <= 4; j++) {
      box([x + j * w / 9, 16 + 1.78 * i, z + w / 2], [0.16, 1.85, 0.2], 0x6f4330, glow);
    }
  }
  rod([x, 22, z], [x, 28, z], 1.42, lit(0xffdfb1, 3), glow, 0.41);
  rod([x, 28, z], [x, 34, z], 0.2, lit(0xeeeaff, 3), glow, 0.09);
  haze([x, 22, z + 3], 25, 0xffaf59, 0.34);
  for (let i = 0; i < 12; i++) {
    const side = i % 2 ? 1 : -1;
    box([side * (i * 8 + 2), -31, -68], [0.32, 0.1, 115], lit(0xffa452, 2), glow);
  }
}

export function build(s) {
  const { scene, rand, range, pick, part, group, box, ball, rod, ring, panel, shadow, point, haze, metal, glow, surface, basic } = s;
  scene.fog = new T.FogExp2(0x202d50, 0.0048);
  scene.add(new T.HemisphereLight(0xffe2d0, 0xc8a8aa, 0.53));
  manhattan(s);
  const brass = 0xd9a765, frame = 0x201c22;
  const oak = surface({ roughness: 0.36, map: paint(128, 512, (g, w, h) => {
    g.fillStyle = '#ad7953'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 4000; i++) {
      g.fillStyle = pick(['#35140536', '#e2b28b33']);
      g.fillRect(rand() * w, rand() * h, range(0.5, 2), rand() * 120);
    }
  }) });
  for (let j = 0; j < 64; j++) for (let k = -2; k <= 2; k++) {
    const start = Math.max(-6, k * 3 + (j % 2) * 1.5 - 1.5);
    const end = Math.min(6, k * 3 + (j % 2) * 1.5 + 1.5);
    if (end <= start) continue;
    box([j * 0.25 - 7.875, -0.06, (start + end) / 2], [0.248, 0.12, end - start - 0.01], lit(0xffebcc, range(0.47, 0.84)), oak);
  }
  box([0, 5.14, 0], [16, 0.3, 12], 0xb59170);
  box([0, 4.92, 0], [14.6, 0.18, 10.6], 0x49372c);
  box([0, 4.81, 0], [14.52, 0.04, 10.52], lit(0xffad51, 3), glow);
  box([0, 4.71, 0], [14.55, 0.16, 10.55], 0xebd4b9);
  for (const side of [-1, 1]) {
    for (let i = -3; i <= 3; i++) {
      box([7.96 * side, 2.5, i * 1.98], [0.16, 5, 0.067], frame, metal);
      if (side < 0 || Math.abs(i) > 0) box([i * 2.26, 2.5, side * 5.96], [0.076, 5, 0.14], frame, metal);
    }
    for (const y of [0.1, 3.98]) {
      box([0, y, side * 5.96], [16, 0.085, 0.13], frame, metal);
      box([side * 7.96, y, 0], [0.14, 0.085, 12], frame, metal);
    }
    for (let i = 0; i < 13; i++) {
      ball([side * (6.82 + 0.084 * i), 2.5, -5.58 + 0.1 * (i % 2)], [0.073, 3.08, 0.12], 0x97867d);
    }
  }
  point([0, 3.4, -4.95], 0x8bb5ff, 21, 10);
  // Independent rounded upholstered panels, including the loose pillows.
  const cloth = surface({ map: paint(256, 256, (g, w, h) => {
    g.fillStyle = '#f1e9df'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 22000; i++) {
      g.fillStyle = pick(['#32253934', '#ffeddc63']);
      g.fillRect(rand() * w, rand() * h, 1, 3);
    }
  }) });
  function cushion(p, size, color, angle = 0) {
    const geo = new T.BoxGeometry(...size, 9, 9, 9), v = geo.attributes.position;
    const radius = Math.min(...size) * 0.4;
    for (let i = 0; i < v.count; i++) {
      const pos = new T.Vector3().fromBufferAttribute(v, i);
      const core = new T.Vector3(...size.map((d, k) => T.MathUtils.clamp(pos.getComponent(k), radius - d / 2, d / 2 - radius)));
      v.setXYZ(i, ...pos.sub(core).setLength(radius).add(core).toArray());
    }
    geo.computeVertexNormals();
    part(geo, p, [1, 1, 1], color, cloth, angle);
  }
  const rug = surface({ map: paint(1024, 768, (g, w, h) => {
    g.fillStyle = '#aea292'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 35; i++) {
      g.strokeStyle = '#5c5146'; g.lineWidth = i % 4 ? 2 : 8;
      g.beginPath(); g.arc(0, h, i * 34, -1.57, 0); g.stroke();
    }
    for (let i = 0; i < 42000; i++) {
      g.fillStyle = pick(['#47373843', '#ffeed653']); g.fillRect(rand() * w, rand() * h, 2, 5);
    }
  }) });
  box([-1.1, 0.014, -0.65], [7.7, 0.028, 5.72], 0xffffff, rug);
  function sofa(n) {
    shadow(0, 0, n * 1.72, 1.95, 0.036);
    box([0, 0.14, 0], [n * 1.04, 0.2, 1], 0x352119);
    for (let i = 0; i < n; i++) {
      const x = i * 1.05 - (n - 1) * 0.525;
      cushion([x, 0.335, 0], [1.045, 0.29, 1.13], 0xfdf0d5);
      cushion([x, 0.695, -0.436], [1.04, 0.65, 0.31], 0xe8d8b7, [-0.13, 0, 0]);
      if (i !== 1) cushion([x + 0.12, 0.68, -0.16], [0.52, 0.5, 0.195], pick([0xad5628, 0x463436, 0xbaa788]), [-0.32, 0, range(-0.37, 0.37)]);
    }
    for (const side of [-1, 1]) cushion([side * (n * 0.525 + 0.12), 0.47, 0], [0.25, 0.61, 1.1], 0xe4d0b2);
  }
  group([-3.92, 0, -0.4], Math.PI / 2, () => sofa(4));
  group([-1.1, 0, -2.68], 0, () => sofa(3));
  group([1.4, 0, -0.95], -1.22, () => sofa(1));
  group([-1.05, 0, -0.45], 0, () => {
    shadow(0, 0, 3.4, 2.35, 0.04);
    for (const x of [-0.82, 0.82]) box([x, 0.19, 0], [0.21, 0.34, 1.04], brass, metal);
    box([0, 0.393, 0], [2.53, 0.106, 1.32], 0x372b29, metal);
    for (let j = 0; j < 4; j++) box([0.68, 0.47 + j * 0.05, 0.22], [0.54, 0.049, 0.42], j % 2 ? 0xece3ce : 0x54271b, s.matte, 0.08 * j);
    ball([-0.4, 0.64, 0.03], [0.22, 0.24, 0.22], 0x965632, metal);
    for (let i = 0; i < 14; i++) {
      const tip = [range(-0.8, 0.05), range(1.03, 1.44), range(-0.31, 0.31)];
      rod([-0.4, 0.78, 0.03], tip, 0.007, 0x627137);
      ball(tip, [0.095, 0.075, 0.095], pick([0xfff5e4, 0xd9604c, 0xe6bba3]));
    }
  });
  // Offset brass light hoops hung on fine cables.
  for (let j = 0; j < 3; j++) {
    const r = 1.23 - j * 0.26, y = 3.68 - j * 0.32;
    group([-1, y, -0.6], [0.14 * (j - 1), 0, j % 2 ? -0.29 : 0.18], () => {
      ring([0, 0, 0], r, 0.043, brass, metal, [Math.PI / 2, 0, 0]);
      ring([0, -0.036, 0], r, 0.021, lit(0xffc37a, 6), glow, [Math.PI / 2, 0, 0]);
    });
    for (let i = 0; i < 3; i++) {
      const x = -1 + Math.cos(i * tau / 3) * r, z = -0.6 + Math.sin(i * tau / 3) * r;
      const tilt = new T.Euler(0.14 * (j - 1), 0, j % 2 ? -0.29 : 0.18, 'YXZ');
      const p = new T.Vector3(x + 1, 0, z + 0.6).applyEuler(tilt).add(new T.Vector3(-1, y, -0.6));
      rod(p.toArray(), [p.x, 4.7, p.z], 0.006, frame);
    }
  }
  point([-1, 3.05, -0.6], 0xffcd91, 30, 9);
  // Walnut library, art and a ribbon of flame on the stone hearth.
  group([7.3, 0, 0], -Math.PI / 2, () => {
    box([0, 2.35, 0], [10.5, 4.7, 0.54], 0xb78d70, oak);
    for (const x of [-3.78, 3.78]) for (let i = 0; i < 6; i++) {
      const y = 0.35 + i * 0.63;
      box([x, y, 0.53], [2.44, 0.066, 0.57], 0x96654b, oak);
      box([x, y + 0.56, 0.56], [2.32, 0.017, 0.13], lit(0xffb55f, 3), glow);
      for (let j = 0; j < 24; j++) if ((i + j) % 17 < 10) {
        const h = range(0.27, 0.49);
        box([x - 1.1 + j * 0.094, y + 0.034 + h / 2, 0.54], [0.087, h, 0.32], pick([0xb56537, 0xab9166, 0x5e3731, 0x21323c, 0xe6cc9f]));
      }
    }
    box([0, 2.25, 0.46], [4.95, 4.5, 0.58], 0x574a43);
    box([0, 0.71, 0.78], [4.25, 0.59, 0.16], 0x0c0909);
    box([0, 0.33, 0.89], [4.85, 0.15, 0.82], 0x837365);
    panel([0, 2.7, 0.77], 3.61, 2.31, 0xffffff, surface({ map: paint(640, 400, g => {
      g.fillStyle = '#d5c2a1'; g.fillRect(0, 0, 640, 400);
      for (const [x, y, r, c] of [[360, 160, 126, '#ae4022'], [112, 396, 195, '#22232b'], [573, 393, 150, '#bb8547']]) {
        g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, tau); g.fill();
      }
    }) }));
    point([0, 3.2, 2], 0xffda9b, 7, 5);
    for (let j = 0; j < 140; j++) ball([range(-2, 2), 0.46, 0.9], [0.047, range(0.04, 0.2), 0.033], lit(pick([0xff4806, 0xffad2a]), 4), glow, 0, 6);
  });
  const fire = point([5.95, 0.7, 0], 0xff6316, 4, 5);
  for (const z of [-3.68, 2.35]) {
    const x = -5.35;
    rod([x, 0, z], [x, 1.67, z], 0.028, brass, metal);
    rod([x, 0, z], [x, 0.059, z], 0.34, brass, metal);
    rod([x, 1.42, z], [x, 1.99, z], 0.49, lit(0xffcf8e, 2), glow, 0.33, 36);
    point([x, 1.47, z], 0xffb556, 12, 6);
    haze([x, 1.7, z + 0.4], 2.5, 0xffb356, 0.34);
  }
  for (const [x, z] of [[-6.6, 0.7], [5.68, -4.3], [5.7, 4.18]]) {
    rod([x, 0, z], [x, 0.77, z], 0.29, 0x998672, s.matte, 0.43, 24);
    for (let i = 0; i < 36; i++) {
      const tip = [x + range(-0.69, 0.69), range(1.3, 2.64), z + range(-0.59, 0.59)];
      rod([x, 0.65, z], tip, 0.012, 0x423b21);
      ball(tip, [0.16, 0.42, 0.036], pick([0x374b22, 0x55642d]), s.matte, [range(-1, 1), rand() * tau, 0.66]);
    }
  }
  return t => { fire.intensity = 4 + Math.sin(t * 11) * 0.54 + Math.sin(t * 23) * 0.23; };
}
