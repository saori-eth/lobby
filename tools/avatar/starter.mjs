// A plain grown-up in a shirt, trousers and shoes, to begin from. All of it is yours to change: no number here is a rule. Lengths are millimetres:
// +X is the character's right, +Y is up from the ground, and they look towards -Z. What is on both sides is made once, on the right, and mirrored.
const SHOULDER = [160, 1338, 12], ELBOW = [300, 1128, 24], WRIST = [418, 938, -12], HIP = [82, 905, 4], KNEE = [98, 505, -6], ANKLE = [108, 110, 12];
/** Where it bends. The mesh is moved by these, so they belong in the middle of each limb. */
export const joints = { neck: [0, 1400, 15], head: [0, 1470, 10], shoulder: SHOULDER, elbow: ELBOW, wrist: WRIST, hip: HIP, knee: KNEE, ankle: ANKLE };

const HEAD = [0, 1608, 12]; // The middle of the skull, which hair goes around.
/** A place so far out from the middle of the skull, in a direction. */
const out = (x, y, z, far) => { const l = Math.hypot(x, y, z); return [HEAD[0] + (x / l) * far * .92, HEAD[1] + (y / l) * far, HEAD[2] + (z / l) * far * 1.04]; };

export default ({ part, ball, limb, box, join, cut, keep, grow, shell, mirror, turn, move, above, below, ahead, behind, folds, patch, line, band, lock, twin }) => {
  // THE HEAD. A cartoon face is a smooth egg with a small chin: the eyes, brows and mouth are painted on, and only shallow sockets and the tip of a nose are shaped.
  const face = join(34, ball([0, 1604, 10], [86, 97, 100]), ball([0, 1535, -22], [69, 68, 70]), mirror(limb([44, 1512, -10], [0, 1462, -70], 26, 12.5)), mirror(ball([40, 1530, -52], [22, 20, 26])));
  const nose = limb([0, 1552, -86], [0, 1526, -98], 2.5, 4.2);
  const ear = turn(cut(4, ball([83, 1550, 14], [8, 29, 17]), ball([91, 1552, 10], [5.5, 20, 10])), [0, -26, -10], [83, 1550, 14]);
  const neck = join(20, limb([0, 1345, 30], [0, 1505, 14], 47, 41));
  part('head', '#d9a184', 'skin', { with: ['head', 'body'], fine: 1.2, keep: 2.5 }, join(18, join(12, cut(14, face, mirror(ball([36, 1560, -126], [30, 20, 34]))), nose, mirror(ear)), neck));

  // THE HAIR. A cap that covers the scalp and ends in a real edge, some 10 mm above the skin: what runs out flat into it is ragged when it is cut down.
  // Over it flat locks that begin at the crown and end in a point. Locks look best large, few and overlapping.
  part('scalp', '#3a2a26', 'cloth', { with: 'head' }, keep(4, ball([0, 1608, 16], [95, 101, 108]), join(0, above(1650), keep(0, behind(-30), above(1566)), keep(0, behind(20), above(1532)))));
  const locks = [];
  for (const [x, tipX, tipY, wide] of [[-.62, -80, 1545, 24], [-.36, -52, 1556, 25], [-.1, -18, 1562, 25], [.16, 20, 1566, 24], [.42, 52, 1556, 24], [.66, 82, 1545, 22]])
    locks.push(lock([[...out(x * .4, 1, -.1, 101), wide * .6, 8], [...out(x * .8, .8, -.55, 107), wide, 13], [...out(x, .4, -.85, 110), wide, 13], [tipX, tipY, -112 + Math.abs(tipX) * .35, 1, 1]], HEAD));
  for (let i = 0; i < 9; i++) { const a = (-120 + i * 30) * Math.PI / 180, x = Math.sin(a), z = Math.cos(a); locks.push(lock([[...out(x * .3, 1, z * .3, 102), 18, 8], [...out(x, .6, z, 108), 34, 14], [...out(x, 0, z, 109), 34, 14], [...out(x, -.75, z, 112), 2, 1]], HEAD)); }
  part('hair', '#4a342e', 'cloth', { with: 'head', keep: 1.2 }, ...locks);

  // THE BODY under the clothes is never a part of its own: clothes are this, a little larger.
  const torso = join(55, ball([0, 1262, 6], [138, 150, 92]), ball([0, 1085, 2], [112, 150, 82]), ball([0, 945, 10], [142, 105, 104]), mirror(limb([30, 1375, 18], SHOULDER, 50, 52)));
  const arm = join(12, limb(SHOULDER, ELBOW, 54, 45), limb(ELBOW, WRIST, 45, 34));
  const creases = folds([[[262, 1150, -20], [335, 1150, 50], 10, 7], [[268, 1118, -26], [345, 1120, 48], 9, 8], [[262, 1135, -22], [340, 1136, 50], 6, -6], [[288, 1090, -22], [352, 1092, 44], 9, 6], [[215, 1235, -38], [275, 1205, 50], 12, 5], [[140, 1330, -60], [105, 1262, -95], 12, 6], [[100, 1010, -95], [40, 985, -110], 11, 6]]);
  part('shirt', '#e8e2d4', 'cloth', { with: ['body', 'arms'] }, cut(3, keep(3, grow(join(30, torso, mirror(arm)), 6, creases, band(940, 965, 2)), above(925)), limb([0, 1370, 20], [0, 1520, 10], 58, 62)));

  const knees = folds([[[45, 455, -75], [152, 440, -50], 13, 9], [[45, 440, -75], [150, 424, -50], 7, -6], [[48, 300, -55], [160, 275, -40], 14, 9], [[50, 255, -55], [168, 240, -30], 13, 11], [[48, 278, -55], [162, 258, -34], 7, -6], [[45, 515, 75], [150, 530, 60], 14, 9]]);
  const leg = join(35, limb(HIP, KNEE, 88, 62), limb(KNEE, [107, 150, 10], 61, 54), ball([104, 370, 18], [66, 150, 70]));
  part('trousers', '#4b5876', 'cloth', { with: 'legs' }, keep(4, grow(join(35, keep(10, grow(torso, 10), below(1000)), mirror(leg)), knees), above(150)));

  // SHOES, a sole apart from what is on it.
  const shoe = keep(3, join(30, limb([108, 175, 12], [108, 80, 10], 50, 48), ball([110, 48, -55], [52, 54, 118]), ball([108, 50, 12], [46, 56, 58])), above(18));
  const sole = keep(2, join(26, ball([110, 30, -60], [60, 90, 126]), ball([108, 30, 14], [54, 90, 66])), above(0), below(28));
  part('shoes', '#8a4a34', 'leather', { with: 'legs' }, mirror(join(0, shoe, sole)));

  // HANDS, along the arm: a palm, four fingers and a thumb. `at` is so far along it, towards the palm, and behind it: the thumb is ahead, and fingers bend
  // towards the palm.
  const sub = (a, b) => a.map((x, i) => x - b[i]), unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const along = unit(sub(WRIST, ELBOW)), across = unit(cross(along, [0, 0, 1])), front = cross(across, along), at = (a, b, c) => WRIST.map((w, i) => w + along[i] * a + across[i] * b + front[i] * c);
  const fingers = [[-26, 60], [-9, 70], [9, 66], [26, 52]].map(([c, l]) => join(2, limb(at(78, 0, c), at(78 + l * .55, 6, c * 1.1), 9.8, 8.8), limb(at(78 + l * .55, 6, c * 1.1), at(78 + l * 1.05, 20, c * 1.12), 8.8, 7.2)));
  const palm = join(20, limb(at(-30, 0, 0), at(10, 0, 0), 26, 25, { flat: .8, way: across }), limb(at(20, 0, -4), at(70, 0, 2), 31, 36, { flat: .46, way: across })), thumb = join(3, limb(at(24, 4, -28), at(52, 13, -45), 12.5, 10.5), limb(at(52, 13, -45), at(82, 20, -50), 10.5, 8.2));
  part('hands', '#d9a184', 'skin', { with: 'arms', fine: 1.2 }, mirror(join(5, join(10, palm, thumb), ...fingers)));
};
