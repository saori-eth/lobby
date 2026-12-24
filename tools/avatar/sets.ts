// What a paint.json has besides strokes (../../packages/engine/extras/sculpt/SculptStrokes): sets, which are strokes that are moved, made larger and
// turned as one, such as an eye. A file knows nothing of them. They are laid out here, before anything else is made of the strokes.
type Fields = Record<string, unknown>;
type P2 = [number, number];

const KEYS = ['set', 'about', 'move', 'size', 'turn'], PLACES = ['line', 'area', 'ring', 'disc', 'text'];
/** From where one sees both sides of the middle. */
const BOTH = ['front', 'back', 'top', 'bottom'];

const numbers = (value: unknown, count: number, says: string): number[] => {
  const all = [value].flat();
  if (all.length !== count || !all.every((n) => typeof n === 'number' && Number.isFinite(n))) throw new Error(says);
  return all as number[];
};

/** One stroke of a set where it comes to be. What is round stays round, and fits in what became narrower. */
function moved(stroke: Fields, [ax, ay]: P2, [dx, dy]: P2, [wide, high]: P2, degrees: number): Fields {
  const at = PLACES.find((name) => name in stroke), out = { ...stroke }, given = at && stroke[at], much = Math.min(wide, high);
  for (const key of ['width', 'soft']) if (typeof stroke[key] === 'number') out[key] = (stroke[key] as number) * much;
  if (!at || !Array.isArray(given) || stroke.from === 'around') return out;
  const round = at === 'ring' || at === 'disc', places = (round ? [given] : at === 'text' ? [given.slice(1)] : given) as number[][];
  // What is on the other side of the middle goes the other way, like the picture in a mirror.
  const over = BOTH.includes(stroke.from as string) && ax && places.every((one) => Array.isArray(one) && one[0] * ax < 0) ? -1 : 1, angle = (degrees * Math.PI) / 180, [c, s] = [Math.cos(angle), Math.sin(angle)];
  const put = (one: number[]): number[] => {
    if (!Array.isArray(one)) return one;
    const [x, y, ...rest] = one, u = (x * over - ax) * wide, v = (y - ay) * high;
    return [(ax + dx + u * c - v * s) * over, ay + dy + u * s + v * c, ...rest.map((n, i) => (i ? n + degrees * over : n * much))];
  };
  out[at] = round ? put(given as number[]) : at === 'text' ? [given[0], ...put(places[0].length === 3 ? [...places[0], 0] : places[0])] : places.map(put);
  return out;
}

/** All strokes of a file's list, those of its sets where they come to be. `names` says what each is called: its place in the list, and in its set. */
export function laidOut(list: readonly unknown[]): { strokes: unknown[]; names: string[] } {
  const strokes: unknown[] = [], names: string[] = [];
  list.forEach((one, i) => {
    if (!one || typeof one !== 'object' || !('set' in one)) {
      strokes.push(one);
      names.push(`Stroke ${i + 1}`);
      return;
    }
    const set = one as Fields, what = `Set ${i + 1}`;
    for (const key of Object.keys(set)) if (!KEYS.includes(key)) throw new Error(`${what} has no field ${key.slice(0, 24)}. Use ${KEYS.join(', ')}.`);
    if (!Array.isArray(set.set) || !set.set.length) throw new Error(`${what} is a list of strokes.`);
    const about = numbers(set.about ?? [0, 0], 2, `The about of ${what} is the place that stays where it is: [35,1558].`) as P2, move = numbers(set.move ?? [0, 0], 2, `The move of ${what} is two numbers in millimetres: [2,-4].`) as P2;
    const size = numbers([set.size ?? 1].flat().length === 1 ? [set.size ?? 1, set.size ?? 1].flat() : set.size, 2, `The size of ${what} is how many times as large it is, or as wide and as high: 1.2 or [1.2,0.9].`) as P2;
    const [turn] = numbers(set.turn ?? 0, 1, `The turn of ${what} is in degrees.`);
    if (size.some((n) => !(n > 0.05 && n < 20))) throw new Error(`The size of ${what} is from 0.05 to 20.`);
    if (('size' in set || 'turn' in set) && !('about' in set)) throw new Error(`${what} has a size or a turn, so say with about which place stays where it is: "about":[35,1558].`);
    set.set.forEach((stroke, k) => {
      if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke) || 'set' in stroke) throw new Error(`Stroke ${k + 1} of set ${i + 1} is a stroke, and not a set.`);
      strokes.push(moved(stroke as Fields, about, move, size, turn));
      names.push(`Stroke ${k + 1} of set ${i + 1}`);
    });
  });
  return { strokes, names };
}
