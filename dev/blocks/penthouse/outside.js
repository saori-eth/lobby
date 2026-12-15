export function outside(m, { random }) {
  const steel = 0x372e29, lamp = { colour: 0xffce8b, kind: 'glow' };
  m.box(0, 0.09, 0, 15.98, 0.18, 11.98, 0x443c38);
  for (let i = 0; i < 48; i++) m.box(-7.8333 + i / 3, 0.21, 0, 0.328, 0.06, 11.96, { colour: 0x985f38, shade: 0.55 + random() * 0.33 });
  for (const sign of [-1, 1]) {
    for (let i = -3; i <= 3; i++) {
      m.box(sign * 7.9, 2.61, i * 1.95, 0.16, 4.8, 0.076, steel);
      if (sign < 0 || i !== 0) m.box(i * 2.26, 2.61, sign * 5.89, 0.076, 4.8, 0.16, steel);
    }
    for (const y of [0.28, 4.2, 4.92]) {
      m.box(0, y, sign * 5.89, 15.95, 0.08, 0.17, steel);
      m.box(sign * 7.9, y, 0, 0.17, 0.08, 11.98, steel);
    }
  }
  m.box(0, 5, 0, 15.97, 0.15, 11.97, lamp);
  m.box(0, 5.22, 0, 15.98, 0.32, 11.98, 0x262328);
  m.box(-1.1, 0.25, -0.65, 7.7, 0.02, 5.72, 0x9f886e);
  for (const [x, z, a, n] of [[-3.92, -0.4, Math.PI / 2, 4], [-1.1, -2.68, 0, 3], [1.4, -0.95, -1.22, 1]]) {
    m.push(x, 0.26, z, a);
    for (let j = 0; j < n; j++) {
      const u = (j - (n - 1) / 2) * 1.05;
      m.box(u, 0.28, 0, 1.04, 0.44, 1.1, 0xedd7b5).box(u, 0.69, -0.42, 1.04, 0.65, 0.28, 0xe5cba1);
      m.box(u, 0.68, -0.17, 0.5, 0.45, 0.22, j % 2 ? 0x644139 : 0xa9552a);
    }
    m.pop();
  }
  m.box(-1, 0.61, -0.45, 2.53, 0.14, 1.32, steel);
  for (const x of [-1.8, -0.2]) m.box(x, 0.4, -0.45, 0.21, 0.35, 1.04, 0xe7a641);
  for (const z of [-3.68, 2.35]) {
    m.rod([-5.35, 0.24, z], [-5.35, 1.8, z], 0.034, 0xd89c57);
    m.rod([-5.35, 1.65, z], [-5.35, 2.22, z], 0.49, lamp, { top: 0.33, sides: 16 });
  }
  for (let j = 0; j < 3; j++) {
    const r = 1.23 - j * 0.26, y = 3.86 - j * 0.32;
    const at = a => [-1 + Math.cos(a) * r, y + Math.cos(a) * (j % 2 ? 0.23 : -0.14), -0.6 + Math.sin(a) * r];
    for (let i = 0; i < 36; i++) {
      const p = at(i * Math.PI / 18);
      m.rod(p, at((i + 1) * Math.PI / 18), 0.04, lamp);
      if (i % 12 === 0) m.rod(p, [p[0], 5, p[2]], 0.009, steel);
    }
  }
  m.box(7.4, 2.6, 0, 0.85, 4.8, 10.5, 0x603823);
  m.box(6.9, 2.6, 0, 0.57, 4.8, 4.95, 0x393536);
  m.box(6.6, 0.82, 0, 0.17, 0.25, 4.1, { colour: 0xff6c1c, kind: 'glow' });
  for (const z of [-3.8, 3.8]) for (let j = 0; j < 6; j++) {
    m.box(6.7, 0.6 + j * 0.66, z, 0.54, 0.067, 2.5, 0x8d6541);
    for (let i = 0; i < 16; i++) m.box(6.72, 0.83 + j * 0.66, z + i * 0.14 - 1.1, 0.32, 0.4, 0.13, { colour: 0xe6a577, shade: random() });
  }
}
