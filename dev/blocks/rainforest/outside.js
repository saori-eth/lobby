// The cutaway keeps the path open all the way to the falls.
export function outside(m, { random }) {
  const water = { colour: 0x276c68, kind: 'glow' };
  m.box(0, 0.04, 0, 19.98, 0.08, 19.98, water);
  for (let i = 0; i < 57; i++) {
    m.box(0, 0.15, -5 + i * 0.264, 2, 0.12, 0.245, { colour: 0xa17146, shade: 0.7 + random() * 0.5 });
  }
  for (const x of [-0.89, 0.89]) for (let z = -5; z < 10; z += 2.45) {
    m.rod([x, 0.08, z], [x, 1.19, z], 0.085, 0x6c4531);
    if (z > 9) break;
    for (const y of [0.6, 1.1]) {
      const mid = [x, y - 0.15, z + 1.225];
      m.rod([x, y, z], mid, 0.03, 0xd4ac71).rod(mid, [x, y, z + 2.45], 0.03, 0xd4ac71);
    }
  }
  for (let i = 0; i < 30; i++) {
    const x = random() * 14 - 7;
    m.sphere(x, 4.7, -8.5, 1.6, 3 + random() * 1.6, 1.4, 0x354539, 7, 5);
    m.box(random() * 4 - 2, 3.86, -7 + random() * 0.6, 0.28, 7.65, 0.12,
      { colour: 0xa0efe6, kind: 'glow', shade: 0.45 + random() * 0.55 });
  }
  for (const side of [-1, 1]) for (let i = 0; i < 24; i++) {
    const x = side * (3.2 + random() * 4), z = random() * 14.4 - 7.2, h = 9 + random() * 10;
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
