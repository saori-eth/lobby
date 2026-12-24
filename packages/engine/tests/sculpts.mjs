// A figure for the tests of sculpted avatars: a body, two arms, two legs and a head, each a closed tube, in the pose a character is sculpted in. It is
// nothing to look at. The tests that need the engine's sources pass them in, since they are only there once ./resolve-ts.mjs is.

export const joints = {
  neck: [0, 1400, 10], head: [0, 1470, 10], shoulder: [170, 1360, 10], elbow: [350, 1150, 10], wrist: [500, 970, 0], hip: [90, 900, 0], knee: [100, 500, 0], ankle: [105, 90, 10],
};

/** A tube with round ends along a row of places `[x, y, z, how thick]`. */
function tube(rows, around, part, into) {
  const first = into.part.length;
  rows.forEach(([x, y, z, thick], i) => {
    const [a, b] = [rows[Math.max(0, i - 1)], rows[Math.min(rows.length - 1, i + 1)]];
    const along = [0, 1, 2].map((k) => b[k] - a[k]), long = Math.hypot(...along), [u, v, w] = along.map((n) => n / long);
    // Across the way it goes: one direction to the front, and the one that is square to both.
    const front = [-w * u, -w * v, 1 - w * w], far = Math.hypot(...front), f = front.map((n) => n / far), s = [v * f[2] - w * f[1], w * f[0] - u * f[2], u * f[1] - v * f[0]];
    for (let n = 0; n < around; n++) {
      const turn = (n / around) * Math.PI * 2, out = [0, 1, 2].map((k) => s[k] * Math.cos(turn) + f[k] * Math.sin(turn));
      into.place.push(...[x, y, z].map((at, k) => Math.round((at + out[k] * thick) * 2) / 2));
      into.normal.push(...out);
      into.part.push(part);
    }
  });
  const ring = (i, n) => first + i * around + (n % around);
  for (let i = 0; i + 1 < rows.length; i++) for (let n = 0; n < around; n++) into.index.push(ring(i, n), ring(i + 1, n), ring(i, n + 1), ring(i, n + 1), ring(i + 1, n), ring(i + 1, n + 1));
  for (let n = 1; n + 1 < around; n++) into.index.push(ring(0, 0), ring(0, n), ring(0, n + 1), ring(rows.length - 1, 0), ring(rows.length - 1, n + 1), ring(rows.length - 1, n));
}

const steps = (from, to, count) => Array.from({ length: count + 1 }, (_, i) => from.map((n, k) => n + ((to[k] - n) * i) / count));

/** The figure's parts by name, and its mesh. `around` is how many points go around each tube. */
export function figure(around = 16) {
  const into = { place: [], normal: [], index: [], part: [] };
  const parts = [
    { name: 'coat', dye: 0x2b3a67, made: 'cloth', moves: ['body', 'arms'] },
    { name: 'trousers', dye: 0x30343c, made: 'cloth', moves: ['body', 'legs'] },
    { name: 'face', dye: 0xe0ac8a, made: 'skin', moves: ['head'] },
    { name: 'boots', dye: 0x5a3b28, made: 'leather', moves: ['legs'] },
  ];
  tube([[0, 880, 0, 120], ...steps([0, 900, 0, 150], [0, 1340, 0, 165], 8), [0, 1400, 0, 60]], around, 0, into);
  for (const side of [1, -1]) {
    tube([...steps([150 * side, 1350, 10, 62], [350 * side, 1150, 10, 48], 5), ...steps([380 * side, 1115, 9, 46], [500 * side, 970, 0, 34], 4)], around, 0, into);
    tube([...steps([90 * side, 930, 0, 88], [100 * side, 500, 0, 62], 7), ...steps([101 * side, 450, 2, 60], [104 * side, 220, 8, 50], 4)], around, 1, into);
    tube([...steps([104 * side, 240, 8, 58], [106 * side, 60, 0, 48], 3), [106 * side, 4, -20, 52]], around, 3, into);
  }
  tube([[0, 1400, 0, 50], [0, 1450, 0, 70], ...steps([0, 1500, 0, 92], [0, 1640, 0, 90], 4), [0, 1700, 0, 40]], around, 2, into);
  return { parts, joints, place: Float32Array.from(into.place), normal: Float32Array.from(into.normal), index: Uint32Array.from(into.index), part: Uint8Array.from(into.part) };
}

/** One stroke of nearly every kind, as an author writes them. */
export const paint = [
  { on: 'coat', color: '#1d2949', strength: 70, patchy: 40 },
  { on: 'coat', from: 'front', line: [[0, 1340], [0, 900]], width: 6, color: '#c9a24a', finish: 'metal', raise: 1, mirror: true },
  { on: 'coat', from: 'around', line: [[0, 940], [50, 936], [100, 940]], width: 14, finish: 'leather', color: '#4a2f1f', smooth: true },
  { on: 'coat-arms', from: 'side', area: [[-40, 1200], [40, 1200], [40, 1260]], color: '#d5273a', soft: 4, fade: ['none', 90] },
  { on: ['trousers'], from: 'front', ring: [90, 520, 30], width: 5, marks: [6, 2], every: 9, color: '#101010', between: [-200, 0] },
  { on: 'face', from: 'front', disc: [32, 1570, 11], color: '#ffffff', mirror: true },
  { on: 'face', from: 'front', disc: [32, 1568, 6], color: '#2c6bd1', fade: '#0a1430', mirror: true },
  { on: 'boots', color: '#2a1a10', ribs: [12, 3, 0], raise: -0.5 },
  { from: 'back', text: ['K-7', -60, 1250, 60], color: '#f0f0f0' },
];

/** The file of the plain figure, for whoever only needs an avatar. The sources are to be importable by then (./resolve-ts.mjs). */
export async function plainFile() {
  const { groupNames, packSculpt } = await import('../extras/sculpt/SculptCode.ts'), { strokesOf } = await import('../extras/sculpt/SculptStrokes.ts'), plain = figure();
  return packSculpt({ ...plain, paint: strokesOf(paint, groupNames(plain.parts)) });
}
