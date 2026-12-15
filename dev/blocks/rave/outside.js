// Open-sided cutaway of the hall. The roof trusses carry the lasers.
export function outside(m, { random }) {
  const iron = 0x24232f, pink = { colour: 0xff146e, kind: 'glow' }, blue = { colour: 0x00e2ff, kind: 'glow' };
  m.box(0, 0.06, 0, 17.98, 0.12, 23.98, 0x141121);
  m.box(0, 3.77, -11.8, 17.98, 7.54, 0.33, iron);
  m.box(0, 0.34, -9.4, 11.6, 0.44, 4.9, iron);
  m.box(0, 1.12, -8, 5.65, 1.12, 1.15, 0x171422);
  for (let j = 0; j < 64; j++) m.box((j - 31.5) * 0.084, 1.12, -7.39, 0.04, 0.16 + random() * 0.83, 0.04, j < 32 ? blue : pink);
  for (let j = 0; j < 7; j++) {
    const p = i => [Math.cos(i) * (0.85 + j * 0.35), 3.63 + Math.sin(i) * (0.85 + j * 0.35), -10.85 + j * 0.13];
    for (let k = 0; k < 48; k++) {
      if (k % 16 === 0) continue;
      const a = j * 0.37 + k * Math.PI / 24;
      m.rod(p(a), p(a + Math.PI / 24), 0.043, j % 2 ? pink : blue, { sides: 5 });
    }
  }
  for (const d of [-1, 1]) {
    const col = d < 0 ? blue : pink;
    for (let i = 0; i < 8; i++) {
      const z = -10.5 + i * 3;
      m.box(d * 7, 3.8, z, 0.69, 7.6, 0.69, iron);
      m.box(d * 6.62, 3.52, z, 0.06, 4.85, 0.066, col);
      m.box(d * 6.42, 0.15, z, 0.06, 0.05, 2.9, col);
      for (const y of [6.32, 6.85]) m.rod([0, y, z], [d * 8.9, y, z], 0.06, 0x524e60);
      for (let j = 0; j < 12; j++) m.rod([d * j * 0.7, 6.32, z], [d * (j + 1) * 0.7, 6.85, z], 0.04, 0x524e60);
    }
    for (let j = 0; j < 4; j++) {
      m.rod([d * (1.5 + j * 1.2), 6.2, -7.5], [d * (j - 2) * 3.8, 0.22, 10], 0.016, col);
      for (let i = 0; i < 2; i++) {
        const x = d * (3.74 + i * 1.09), y = 0.86 + j * 1.32;
        m.box(x, y, -8.72, 1.05, 1.28, 1.15, 0x14121a);
        m.rod([x, y, -8.15], [x, y, -8.05], 0.39, 0x353543, { sides: 16 });
        m.box(x, y + 0.53, -8.12, 0.24, 0.03, 0.026, col);
      }
    }
    for (let j = 0; j < 21; j++) {
      const x = d * (1 + Math.floor(j / 7) * 1.48 + random() * 0.51), z = j % 7 * 1.87 - 5.6 + random();
      m.rod([x, 0.13, z], [x, 1.51, z], 0.15, 0x181522, { top: 0.23 });
      m.sphere(x, 1.66, z, 0.12, 0.16, 0.12, 0x302530, 8, 6);
      m.rod([x, 1.45, z], [x + 0.42, 1.22 + random() * 0.74, z - 0.24], 0.061, 0x423143);
    }
  }
}
