// THE FILE of a sculpted avatar: a mesh of up to `TRIANGLES`, what its parts are made of, eight joints, and the strokes it is painted with
// (../paint/Strokes). It is some fifteen thousand bytes, and everybody nearby gets it from the world's nodes. There is no picture in it and nothing that can
// be worked out from the rest: where each piece lies on the picture (./SculptLayout), what the pictures show (../paint/Painter) and what moves with which
// bone (./SculptBones) is the affair of whoever looks.
//
// THE MESH is told as it grows. A triangle beside one that is known already needs no more than its third point, which is mostly a new one or the next one
// along the edge of what there is. A new point is told by how far it is from where it would complete a parallelogram, and the way the surface faces there
// by how far that is from what the triangles around it say. So a triangle takes some two bytes, all in all.
//
// IT COMES FROM STRANGERS. `unpackSculpt` gives nothing for anything that `packSculpt` could not have written, and what it may cost to read is bounded by
// the limits here, whatever is in it. Both work it out with the same sums, which are exact on every machine: whole numbers, and `Math.sqrt`.
import { NumberOdds, Odds, Packer, Unpacker, type Bits } from '../paint/Bits';
import { codeStrokes, Dyes, MADE, sound, strokesOf as written, type Made, type Stroke } from '../paint/Strokes';
import { NEEDED, WITH, type Joints, type Place, type With } from './SculptBones';

export const TRIANGLES = 5000;
/** A closed mesh has half as many points as triangles. Where parts end and edges are hard there are more. */
const POINTS = TRIANGLES * 2;
export const PARTS = 64;
/** The largest file. One of the most triangles and strokes takes about a quarter of it. */
export const SCULPT_BYTES = 65536;
/** The first byte. Other kinds of avatar files may come to be. */
const KIND = 1;
/** Points lie on halves of a millimetre. */
const HALF = 2;
/** How many units a millimetre has in the strokes: that is as fine as an eye has to be drawn. */
export const UNIT = 4;
/** How finely the way a surface faces is told. */
const FACING = 63;
/** How far anything may be from where its wearer stands, in millimetres: to the sides, below and above, ahead and behind. */
const ROOM = { x: 1200, low: -60, high: 2250, z: 600 };

export interface Part { dye: number; made: Made; /** What it moves with. */ moves: With[] }
export interface Sculpt {
  joints: Joints;
  parts: Part[];
  /** Millimetres. */
  place: Float32Array;
  normal: Float32Array;
  index: Uint32Array;
  /** Which part each point is of. */
  part: Uint8Array;
  paint: Stroke[];
}

/** What strokes are put on: the parts, and after them the arms of each that has both a body and arms. */
export const sleeved = ({ moves }: Pick<Part, 'moves'>): boolean => moves.includes('arms') && moves.includes('body');
export const groupsOf = (parts: readonly Pick<Part, 'moves'>[]): number[] => [...parts.keys(), ...[...parts.keys()].filter((i) => sleeved(parts[i]))];
/** The same by name, as an author writes them. */
export const groupNames = (parts: readonly (Pick<Part, 'moves'> & { name: string })[]): string[] => groupsOf(parts).map((part, i) => (i < parts.length ? parts[part].name : `${parts[part].name}-arms`));

/** The strokes of a paint.json, for groups of these names. `what` is what one of them is called in a mistake. */
export const strokesOf = (source: unknown, groups: readonly string[], what = (i: number) => `stroke ${i + 1}`): Stroke[] => written(source, groups, { unit: UNIT, made: MADE, what });

type Three = [number, number, number];
/** Which way a surface faces as two whole numbers: the sphere folded out onto a square. */
function folded(x: number, y: number, z: number): [number, number] {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let [u, v] = [x / sum, y / sum];
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
  return [Math.round(u * FACING), Math.round(v * FACING)];
}
function unfolded(u: number, v: number): Three {
  let [x, y] = [u / FACING, v / FACING];
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
  const by = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
  return [x * by, y * by, z * by];
}

/** What the third point of a triangle is: there is no triangle, a new point, the next one along the edge on either side, or some other. */
const THIRD = { none: 0, fresh: 1, before: 2, after: 3, other: 4 } as const;

/** The edges of what there is so far that have a triangle on one side alone, and who has them. */
class Edge {
  /** Triangles by the edge they are to the left of. */
  readonly of = new Map<number, number>();
  /** Along the rim of what there is: from each point to the next, and back. */
  readonly next = new Map<number, number>();
  readonly last = new Map<number, number>();
  static key = (a: number, b: number) => a * 65536 + b;
  /** There is one more triangle. */
  add(a: number, b: number, c: number, triangle: number): void {
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      this.of.set(Edge.key(from, to), triangle);
      if (this.of.has(Edge.key(to, from))) {
        if (this.next.get(from) === to) this.next.delete(from);
        if (this.last.get(to) === from) this.last.delete(to);
        if (this.next.get(to) === from) this.next.delete(to);
        if (this.last.get(from) === to) this.last.delete(from);
      } else {
        // The rim goes the other way than the triangle does.
        this.next.set(to, from);
        this.last.set(from, to);
      }
    }
  }
}

/** Writes a file, or reads one. What it gives when it reads is only as good as its bytes are: see `unpackSculpt`. */
function whole(io: Bits, from?: Sculpt): Sculpt | undefined {
  const plain = new Odds(256), counts = new NumberOdds(), dyes = new Dyes();
  io.tree(plain, 4, KIND);
  // Joints, each from the one before it.
  const far = [0, 1, 2].map(() => new NumberOdds()), joints = {} as Joints;
  let last: Place = [0, 0, 0];
  for (const name of NEEDED) joints[name] = last = last.map((n, k) => n + io.signed(far[k], from ? Math.round(from.joints[name][k]) - n : 0)) as Place;

  const total = io.count(counts, from?.parts.length);
  if (total < 1 || total > PARTS) return;
  const finishes = new Odds(16), moving = new Odds(16), parts = Array.from({ length: total }, (_, i): Part => {
    const one = from?.parts[i], dye = dyes.code(io, one?.dye), made = MADE[io.tree(finishes, 4, one && MADE.indexOf(one.made))], with_ = io.tree(moving, 4, one && one.moves.reduce((sum, name) => sum | (1 << WITH.indexOf(name)), 0));
    return { dye, made, moves: WITH.filter((_, k) => (with_ >> k) & 1) };
  });
  if (parts.some(({ made, moves }) => !made || !moves.length)) return;

  const most = io.count(counts, from && from.index.length / 3), many = io.count(counts, from?.part.length);
  if (most < 1 || most > TRIANGLES || many < 3 || many > POINTS) return;
  // THE SHAPE. The writer numbers the points anew, in the order in which they come up.
  const place: number[] = [], part: number[] = [], index: number[] = [], edge = new Edge();
  const mine = from && { index: from.index, done: new Uint8Array(most), beside: new Map<number, number[]>(), to: new Int32Array(many).fill(-1), was: [] as number[] };
  if (mine) for (let t = 0; t < most; t++) for (let k = 0; k < 3; k++) {
    const key = Edge.key(mine.index[t * 3 + k], mine.index[t * 3 + ((k + 1) % 3)]), all = mine.beside.get(key);
    if (all) all.push(t);
    else mine.beside.set(key, [t]);
  }
  const third = new Odds(8 * 8 * 2), off = [0, 1, 2].flatMap(() => [0, 1, 2].map(() => new NumberOdds())), first = [0, 1, 2].map(() => new NumberOdds()), other = new NumberOdds(), owner = new NumberOdds();
  let bad = false, before = 0;
  /** A point: one there is, told by how long ago it came up, or a new one, near `guess`. `was` is what the writer calls it. */
  const point = (was: number, guess: Place, own: number, near: boolean): number => {
    if (part.length >= many) bad = true;
    if (bad) return 0;
    const here = mine ? [0, 1, 2].map((k) => Math.round(from!.place[was * 3 + k] * HALF)) : undefined;
    let far = 0;
    for (let k = 0; k < 3; k++) {
      // Where one of its numbers is far from the guess, so mostly are the others.
      const by = io.signed(near ? off[k * 3 + (far < 3 ? 0 : far < 12 ? 1 : 2)] : first[k], here ? here[k] - guess[k] : 0);
      far = Math.max(far, Math.abs(by));
      place.push(guess[k] + by);
    }
    part.push(own);
    if (mine) {
      mine.to[was] = part.length - 1;
      mine.was.push(was);
    }
    return part.length - 1;
  };
  const known = (was: number): number => {
    const back = io.count(other, mine ? part.length - 1 - mine.to[was] : 0);
    if (back >= part.length) bad = true;
    return part.length - 1 - back;
  };
  const at = (i: number): Place => [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]];
  const triangle = (a: number, b: number, c: number, line: number[]): void => {
    if (a === b || b === c || a === c || a < 0 || b < 0 || c < 0) bad = true;
    if (bad) return;
    edge.add(a, b, c, index.length / 3);
    index.push(a, b, c);
    // What is beside its last two sides comes next.
    line.push(a, c, c, b);
  };
  let seed = 0, lastSeed: Place = [0, 2000, 0];
  while (index.length < most * 3 && !bad) {
    // It begins anew somewhere: with a triangle of which every point may be new or known.
    if (mine) while (mine.done[seed]) seed++;
    const own = Math.min(255, io.count(owner, mine ? from!.part[mine.index[seed * 3]] : 0));
    if (own >= total) return;
    const three = [0, 1, 2].map((k) => {
      const was = mine?.index[seed * 3 + k] ?? 0, is = !!io.bit(plain, 32 + k, Number(!!mine && mine.to[was] >= 0));
      if (is && !part.length) bad = true;
      if (bad) return 0;
      if (is) return known(was);
      const made = point(was, lastSeed, own, false);
      if (!bad) lastSeed = at(made);
      return made;
    });
    if (mine) mine.done[seed] = 1;
    const line: number[] = [];
    triangle(three[0], three[1], three[2], line);
    if (!bad) line.push(three[1], three[0]);
    while (line.length && index.length < most * 3 && !bad) {
      const b = line.pop()!, a = line.pop()!;
      // The triangle that has the edge from `a` to `b`, if there is none yet, beside the one that has it the other way.
      if (edge.of.has(Edge.key(a, b))) continue;
      const beside = edge.of.get(Edge.key(b, a))!, d = index[beside * 3] + index[beside * 3 + 1] + index[beside * 3 + 2] - a - b;
      const [prev, next] = [edge.last.get(a), edge.next.get(b)];
      let kind: number = THIRD.none, was = 0;
      if (mine) {
        const found = mine.beside.get(Edge.key(mine.was[a], mine.was[b]))?.find((t) => !mine.done[t]);
        if (found !== undefined) {
          mine.done[found] = 1;
          was = [0, 1, 2].map((k) => mine.index[found * 3 + k]).find((v) => v !== mine.was[a] && v !== mine.was[b])!;
          const c = mine.to[was];
          kind = c < 0 ? THIRD.fresh : c === prev ? THIRD.before : c === next ? THIRD.after : THIRD.other;
        }
      }
      kind = io.tree(third, 3, kind, (before + (prev !== undefined && prev === next ? 8 : 0)) * 8);
      before = Math.min(kind, 4);
      if (kind === THIRD.none) continue;
      const guess = [0, 1, 2].map((k) => place[a * 3 + k] + place[b * 3 + k] - place[d * 3 + k]) as Place;
      const c = kind === THIRD.fresh ? point(was, guess, part[a], true) : kind === THIRD.before ? prev ?? -1 : kind === THIRD.after ? next ?? -1 : known(was);
      triangle(a, b, c, line);
    }
  }
  if (bad || part.length !== many) return;

  // WHICH WAY IT FACES, told by what the triangles around each point say.
  const sum = new Float64Array(many * 3), normal = new Float32Array(many * 3), lean = [0, 1, 2, 3].map(() => new NumberOdds());
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [at(index[t]), at(index[t + 1]), at(index[t + 2])], u = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => c[k] - a[k]), out = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (let k = 0; k < 3; k++) for (let n = 0; n < 3; n++) sum[index[t + k] * 3 + n] += out[n];
  }
  let steep = 0;
  for (let i = 0; i < many; i++) {
    const [u, v] = folded(sum[i * 3], sum[i * 3 + 1], sum[i * 3 + 2]), was = mine ? mine.was[i] * 3 : 0, [s, t] = from ? folded(from.normal[was], from.normal[was + 1], from.normal[was + 2]) : [0, 0];
    const du = io.signed(lean[steep], s - u), dv = io.signed(lean[2 + steep], t - v);
    steep = Math.abs(du) + Math.abs(dv) > 10 ? 1 : 0;
    normal.set(unfolded(Math.min(FACING, Math.max(-FACING, u + du)), Math.min(FACING, Math.max(-FACING, v + dv))), i * 3);
  }

  const paint = codeStrokes(io, dyes, from?.paint), groups = groupsOf(parts).length;
  if (!paint.every((stroke) => sound(stroke, groups, UNIT))) return;
  // The last word says that all before it was read as it was written.
  let check = 7;
  for (const n of place) check = (check * 31 + n + 4096) % 65521;
  if (io.tree(plain, 4, check & 15, 64) !== (check & 15) || io.tree(plain, 4, (check >> 4) & 15, 80) !== ((check >> 4) & 15) || io.tree(plain, 4, (check >> 8) & 15, 96) !== ((check >> 8) & 15)) return;
  return { joints, parts, place: Float32Array.from(place, (n) => n / HALF), normal, index: Uint32Array.from(index), part: Uint8Array.from(part), paint };
}

/** What is wrong with one, in the words of its author, if anything is. */
function wrong({ joints, parts, place, index, part, paint }: Sculpt): string | undefined {
  const count = index.length / 3;
  if (count < 1 || count > TRIANGLES) return `${count.toLocaleString('en')} triangles. An avatar has at most ${TRIANGLES.toLocaleString('en')}: cut it down.`;
  if (part.length > POINTS) return `${part.length} points. An avatar has at most ${POINTS}.`;
  if (parts.length < 1 || parts.length > PARTS) return `${parts.length} parts. An avatar has 1 to ${PARTS}.`;
  const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
  for (let i = 0; i < place.length; i++) {
    if (!Number.isFinite(place[i])) return 'A point is nowhere.';
    low[i % 3] = Math.min(low[i % 3], place[i]);
    high[i % 3] = Math.max(high[i % 3], place[i]);
  }
  if (Math.max(-low[0], high[0]) > ROOM.x || low[1] < ROOM.low || high[1] > ROOM.high || Math.max(-low[2], high[2]) > ROOM.z) {
    return `It reaches from ${low.map(Math.round).join(', ')} to ${high.map(Math.round).join(', ')}. Keep it within ${ROOM.x} mm to each side, from ${ROOM.low} to ${ROOM.high} high, and ${ROOM.z} ahead and behind.`;
  }
  if (high[1] - low[1] < 600) return 'It is less than 600 mm tall.';
  const { neck, head, shoulder, elbow, wrist, hip, knee, ankle } = joints, apart = (a: Place, b: Place) => Math.sqrt([0, 1, 2].reduce((sum, k) => sum + (a[k] - b[k]) ** 2, 0));
  if (NEEDED.some((name) => joints[name].some((n) => !Number.isFinite(n) || Math.abs(n) > ROOM.high))) return 'A joint is far outside of it.';
  if (!(head[1] >= neck[1] && neck[1] > hip[1] + 60 && shoulder[1] > hip[1] + 60 && hip[1] > knee[1] + 20 && knee[1] > ankle[1] + 20)) return 'The joints go up from the ankle over the knee, the hip and the shoulder to the neck and the head.';
  if (apart(shoulder, elbow) < 20 || apart(elbow, wrist) < 20) return 'The shoulder, the elbow and the wrist are at least 20 mm apart.';
  if (shoulder[0] < 5 || hip[0] < 5) return 'The joints are those of the right side, at +x.';
  if (paint.length === 0) return 'It is not painted yet.';
  return undefined;
}

/** Packs one that an author made. It throws, and says what is wrong with it. */
export function packSculpt(sculpt: Sculpt): Uint8Array {
  const said = wrong(sculpt);
  if (said) throw new Error(said);
  const io = new Packer();
  if (!whole(io, sculpt)) throw new Error('This mesh cannot be told.');
  const bytes = io.bytes();
  if (bytes.length > SCULPT_BYTES) throw new Error(`${bytes.length} bytes. An avatar has at most ${SCULPT_BYTES}.`);
  return bytes;
}

/** What is in a file, or nothing if it is none. */
export function unpackSculpt(bytes: Uint8Array): Sculpt | undefined {
  if (!bytes.length || bytes.length > SCULPT_BYTES) return;
  const io = new Unpacker(bytes);
  if (new Unpacker(bytes).tree(new Odds(256), 4) !== KIND) return;
  const read = whole(io);
  return read && io.beyond <= 8 && !wrong(read) ? read : undefined;
}
