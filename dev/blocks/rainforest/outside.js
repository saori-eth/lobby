// From the grid the two teams' cover leads to the waterfall.
export function outside(m, { random }) {
  const navy = 0x152b39, cream = 0xffefd4, aqua = 0x04cec7, orange = 0xff5728;
  m.box(0, 0.04, 0, 19.98, 0.08, 19.98, 0x598443);
  function wall(x, z, width, h, color) {
    m.box(x, h / 2, z, width, h, 0.36, color);
    m.box(x, h - 0.07, z, width, 0.14, 0.38, cream);
    for (const side of [-1, 1]) {
      m.box(x + side * (width / 2 - 0.06), h / 2, z, 0.12, h, 0.4, navy);
      m.rod([x, h * 0.54, z], [x, h * 0.54, z + side * 0.21], h * 0.24, cream);
      m.rod([x, h * 0.54, z], [x, h * 0.54, z + side * 0.24], h * 0.13, 0xb6e331);
    }
  }
  wall(0, -2.6, 3.48, 2.52, aqua);
  for (const side of [-1, 1]) {
    const color = side > 0 ? orange : aqua;
    wall(side * 4.85, 2.8, 2.84, 1.52, color);
    wall(side * 4.1, -6.65, 3.08, 1.68, side > 0 ? aqua : orange);
    const x = side * 2.76;
    m.rod([x, 0, 1.3], [x, 1.84, 1.3], 0.52, side > 0 ? aqua : orange);
    for (const y of [0.12, 0.89, 1.74]) m.rod([x, y, 1.3], [x, y + 0.11, 1.3], 0.56, navy);
    for (const [cx, z, h] of [[2.85, 5.03, 1.28], [4.8, -2.3, 2.56], [3.5, -2.3, 1.28]]) {
      m.box(side * cx, h / 2, z, 1.28, h, 1.28, 0xaf6535);
      for (const y of [0.15, h - 0.08]) m.box(side * cx, y, z, 1.32, 0.15, 1.32, 0xe1a65b);
    }
    m.box(side * 8.9, 0.09, 0, 0.15, 0.02, 18, color);
    m.box(0, 0.09, side * 9, 18, 0.02, 0.12, cream);
  }
  for (let i = 0; i < 30; i++) {
    const x = random() * 14 - 7;
    m.sphere(x, 4.7, -8.5, 1.6, 3 + random() * 1.6, 1.4, 0x354539, 7, 5);
    m.box(random() * 4 - 2, 3.86, -7 + random() * 0.6, 0.28, 7.65, 0.12,
      { colour: 0xa0efe6, kind: 'glow', shade: 0.45 + random() * 0.55 });
  }
  for (const side of [-1, 1]) for (let i = 0; i < 24; i++) {
    const x = side * (6.35 + random() * 0.85), z = random() * 14.4 - 7.2, h = 9 + random() * 10;
    m.rod([x, 0, z], [x, h, z], 0.62, 0x50392a, { top: 0.27 });
    for (let j = 0; j < 4; j++) {
      const dx = Math.cos(j * 1.57), dz = Math.sin(j * 1.57);
      m.rod([x, h - 4, z], [x + dx, h, z + dz], 0.19, 0x624435);
      m.sphere(x + dx, h, z + dz, 1.74, 1.17, 1.74, j % 2 ? 0x397038 : 0x648c29, 7, 4);
    }
    for (let j = 0; j < 8; j++) {
      m.push(x + random() * 2 - 1, 0.1, z + random() * 2 - 1);
      for (let k = 0; k < 9; k++) {
        const dx = Math.sin(k * 2.4), dz = Math.cos(k * 2.4);
        m.quad([0, 0, 0], [dx - dz * 0.4, 1, dz + dx * 0.4],
          [dx * 1.65, random() * 2.3, dz * 1.65], [dx + dz * 0.4, 1, dz - dx * 0.4],
          { colour: k % 3 ? 0x46893a : 0x84b636, shade: 0.55 + random() * 0.55 });
      }
      m.pop();
    }
  }
}
