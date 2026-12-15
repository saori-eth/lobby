export function outside(m, { random }) {
  const amber = { colour: 0xffab43, kind: 'glow' };
  const iron = 0x73656a, asphalt = 0x39313a;
  m.box(0, 0.09, 0, 23.98, 0.18, 15.98, asphalt);
  for (const z of [3.46, 6.3, 6.48]) m.box(0, 0.19, z, 23.98, 0.02, 0.1, z < 4 ? 0xeedccb : 0xffb126);
  for (let x = -11.25; x < 12; x += 1.5) {
    m.box(x, 0.58, -6.57, 0.14, 0.81, 0.17, 0x57443a);
    m.box(x, 0.87, -6.44, 0.096, 0.126, 0.024, amber);
  }
  for (const y of [0.72, 0.95]) m.box(0, y, -6.51, 23.95, 0.13, 0.11, iron);
  for (let i = 0; i < 150; i++) {
    const x = random() * 22.6 - 11.3;
    m.sphere(x, 0.62, -7.23, 0.52, 0.36 + random() * 0.26, 0.52, i % 2 ? 0x454030 : 0x373020, 7, 4);
  }
  for (const [x, z, h, lean] of [[-8, -4.08, 8.1, 0.96], [8.05, -4.25, 9.7, -1.28], [9.46, -3.6, 6.7, -1.3]]) {
    const at = t => [x + lean * t ** 1.5, 0.18 + h * t, z + t * 0.4];
    for (let i = 0; i < 25; i++) m.rod(at(i / 25), at((i + 1) / 25), 0.26 - 0.003 * i, 0x513835, { top: 0.228 - 0.003 * i });
    for (let j = 0; j < 19; j++) {
      m.push(...at(1), j * 2.4);
      const len = 2.24 + random() * 0.9, rise = random();
      for (let k = 0; k < 14; k++) {
        const t = k / 14, u = (k + 1) / 14;
        const a = [len * t, len * t * (rise - 0.87 * t), 0], b = [len * u, len * u * (rise - 0.87 * u), 0];
        const w = 0.55 * Math.sin(t * Math.PI) + 0.04;
        m.rod(a, b, 0.03, 0x362932, { sides: 4, cap: false });
        for (const d of [-1, 1]) m.tri(a, b, [b[0], a[1] - w, d * w], j % 3 ? 0x3b4826 : 0x4e5e2d);
      }
      m.pop();
    }
  }
  m.rod([5.65, 0.18, -4.67], [5.65, 5.4, -4.67], 0.073, iron);
  m.rod([5.65, 5.4, -4.67], [4.02, 5.4, -4.16], 0.068, iron);
  m.sphere(4.02, 5.36, -4.16, 0.48, 0.13, 0.22, amber);
  m.box(5.65, 3.39, -4.67, 2.72, 0.51, 0.086, 0x096348);
  const letters = {
    M: [17, 27, 21, 17, 17, 17, 17], U: [17, 17, 17, 17, 17, 17, 14],
    L: [16, 16, 16, 16, 16, 16, 31], H: [17, 17, 17, 31, 17, 17, 17],
    O: [14, 17, 17, 17, 17, 17, 14], A: [14, 17, 17, 31, 17, 17, 17],
    N: [17, 25, 25, 21, 19, 19, 17], D: [30, 17, 17, 17, 17, 17, 30],
    R: [30, 17, 17, 30, 20, 18, 17],
  };
  const text = 'MULHOLLAND DR';
  for (let i = 0; i < text.length; i++) {
    const rows = letters[text[i]];
    if (!rows) continue;
    for (let y = 0; y < 7; y++) for (let x = 0; x < 5; x++) {
      if (rows[y] & (16 >> x)) m.box(4.434 + (i * 6 + x) * 0.032, 3.51 - y * 0.04, -4.615,
        0.032, 0.04, 0.014, { colour: 0xe3eee6, kind: 'glow' });
    }
  }
  m.push(-4.45, 0.18, -2.36, 0.88);
  m.box(0, 0.54, 0, 1.91, 0.62, 4.44, 0x942332);
  m.box(0, 1.06, 0.19, 1.68, 0.47, 1.91, 0x221e2e);
  m.box(0, 1.31, 0.19, 1.67, 0.08, 1.96, 0x942332);
  for (const d of [-1, 1]) {
    m.box(d * 0.59, 0.69, 2.23, 0.66, 0.175, 0.04, { colour: 0xff1c0a, kind: 'glow' });
    m.box(d * 0.59, 0.69, -2.23, 0.59, 0.175, 0.04, amber);
    for (const z of [-1.42, 1.41]) {
      m.rod([d * 0.75, 0.345, z], [d, 0.345, z], 0.345, 0x13111b, { sides: 16 });
      m.rod([d, 0.345, z], [d * 1.01, 0.345, z], 0.214, 0x948a88, { sides: 16 });
    }
  }
  m.pop();
}
