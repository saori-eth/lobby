// Mounts for the crowd bench (../../systems/ClientCrowdBench): a motorbike in as many versions as are asked for. No two have the
// same bytes, so a page has to keep each of them apart as if somebody had made it.

const motorbike = {
  parts: [
    ['front', '#ff8a2b', 'wheel', 0, -580, -120, 320, 130],
    ['body', '#ff8a2b', 'wheel', 0, 330, 620, 330, 190],
    ['front', '#8c96a6', 'tube', 90, -580, -120, 90, 60, 60, 30, 30, 6, 'mirror'],
    ['front', '#d5273a', 'hull', 0, -210, -300, 120, 30, 0, -190, 20, 160, 60],
    ['front', '#d5273a', 'hull', 0, 30, -200, 180, 150, 0, 90, 60, 320, 230],
    ['front', '#e8f4ff', 'oval', 0, 30, -210, 160, 90, 60, 8, 4, 'glow'],
    ['front', '#24384f', 'hull', 0, 150, -130, 140, 30, 0, 260, 30, 240, 60],
    ['front', '#1c1f27', 'tube', 70, 100, 80, 350, 90, 170, 20, 20, 6, 'mirror'],
    ['body', '#d5273a', 'hull', 0, 810, -460, 300, 200, 0, 810, 50, 220, 170],
    ['body', '#d5273a', 'hull', 140, 690, -520, 60, 260, 130, 520, -40, 60, 220, 'mirror'],
    ['body', '#ff8a2b', 'tube', 180, 680, -500, 170, 520, -40, 10, 10, 4, 'mirror', 'glow'],
    ['body', '#f4efe4', 'hull', 0, 900, -470, 80, 40, 0, 890, 40, 60, 30],
    ['body', '#3b414e', 'hull', 0, 540, -420, 200, 300, 0, 530, 240, 260, 400],
    ['body', '#8c96a6', 'tube', -170, 520, 110, 170, 520, 110, 130, 130, 10],
    ['body', '#1c1f27', 'hull', 0, 370, -440, 140, 100, 0, 300, 260, 260, 140],
    ['body', '#8c96a6', 'tube', 140, 420, 160, 140, 330, 640, 50, 30, 6, 'mirror'],
    ['body', '#1c1f27', 'hull', 0, 820, 40, 240, 90, 0, 860, 440, 220, 70],
    ['body', '#d5273a', 'hull', 0, 800, 200, 220, 100, 0, 940, 840, 100, 60],
    ['body', '#ff2038', 'box', 0, 940, 850, 180, 40, 20, 'glow'],
    ['body', '#8c96a6', 'tube', 170, 400, 100, 200, 560, 760, 40, 60, 8, 'mirror'],
  ],
  joints: { front: [0, 900, -620] },
  moves: [
    ['body', 'roll', 'turn', 48],
    ['body', 'pitch', 'push', 10],
    ['body', 'pitch', 'brake', -6],
    ['front', 'yaw', 'slide', -30],
    ['front', 'yaw', 'turn', 8],
  ],
  rider: { seat: [0, 860, 240], hands: ['front', 300, 130, 230], feet: ['body', 190, 430, 300] },
};

const paints = [
  '#d5273a #ff8a2b', '#1f7ae0 #7ef7ff', '#e8b52c #ff5a36', '#2fae66 #d8ff6b', '#8953f2 #ff8ad8', '#e8ecf5 #35c8ff', '#2a2f3a #ff2038', '#f2762e #ffe08a',
];
/** Where the numbers of a shape are along z. */
const LONG: Record<string, number[]> = { wheel: [2], tube: [2, 5], hull: [2, 7], oval: [2], box: [2] };

type Part = [joint: string, color: string, shape: string, ...rest: (number | string)[]];

export function mountSample(index: number): Record<string, unknown> {
  if (index === 0) return motorbike;
  const { parts, joints, moves, rider } = motorbike as {
    parts: Part[]; joints: { front: number[] }; moves: unknown; rider: { seat: number[]; hands: (string | number)[]; feet: (string | number)[] };
  };
  const [body, trim] = paints[index % paints.length].split(' ');
  // Shorter or longer than the motorbike, and every third one on three wheels.
  const long = 0.88 + 0.07 * (Math.floor(index / 8) % 4), three = index % 3 === 2;
  const along = (z: number) => Math.round((z * long) / 10) * 10;
  const paint = (color: string) => (color === '#d5273a' ? body : color === '#ff8a2b' ? trim : color);
  const { front } = joints, { seat, hands, feet } = rider;
  return {
    parts: parts.map(([joint, color, shape, ...rest]) => {
      const numbers = rest.map((value, at) => (typeof value === 'number' && LONG[shape].includes(at) ? along(value) : value));
      if (shape !== 'wheel' || joint !== 'body') return [joint, paint(color), shape, ...numbers];
      return three ? [joint, trim, shape, 260, ...numbers.slice(1, 4), 130, 'mirror'] : [joint, trim, shape, ...numbers];
    }),
    joints: { front: [front[0], front[1], along(front[2])] },
    moves,
    rider: { seat: [seat[0], seat[1], along(seat[2])], hands, feet: [...feet.slice(0, 3), along(feet[3] as number)] },
  };
}
