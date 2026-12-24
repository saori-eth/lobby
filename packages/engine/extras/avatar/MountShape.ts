// The mesh of a mount. Its file says little of each part (./MountDesign), and that little is all that is ever sent: this page
// rounds it off by itself. A hull and a box get soft edges, a tube gets rounder, and a wheel has a tyre, a rim, spokes, a hub and brake discs. Nothing
// gets larger than its numbers say, or stands anywhere else.
//
// WHAT IS DRAWN HAS A LIMIT OF ITS OWN, `DRAWN_TRIANGLES`, which holds for whatever a stranger sends: thirty people who ride past each
// other have to go on a phone. Each part has a plain way to be drawn that comes to no more than it counts for in its file, so all of them fit that way.
// What is left over goes to the largest parts first.
import type { BufferGeometry } from 'three';
import type { Finish } from './MountFinish';
import { FormWriter, cross, long, minus, occlude, plus, unit, type Coat, type Grid, type Pair, type Place } from './MountForms';

export const DRAWN_TRIANGLES = 2000;
const STEEL = 0x59616f, RUBBER = 0x15171c, IRON = 0xaab0b8;

/** One part, on one side: a part that is mirrored is two of them. */
export interface Piece {
  shape: string;
  /** What it moves with, and where that rests, in metres. The hub is a wheel's own joint. */
  joint: number;
  origin: Place;
  /** The numbers of its part, in millimetres. */
  args: number[];
  dye: number;
  finish: Finish;
  glow: boolean;
}

/** What a piece counts for. `MOUNT_TRIANGLES` is counted in these, and drawn plainly it comes to no more. */
export function plainTriangles(shape: string, args: readonly number[]): number {
  switch (shape) {
    case 'box': return 12;
    case 'gem': return 8;
    case 'triangle': return 1;
    case 'tube': return args[7] ? 4 * args[8] - 4 : 2 * args[8] - 2;
    case 'oval': return 2 * args[6] * (args[7] - 1);
    case 'wheel': return 316;
    default: return 28;
  }
}

/** Why a part cannot be drawn, if it cannot. */
export function flaw(shape: string, args: readonly number[]): string | undefined {
  switch (shape) {
    case 'wheel': return args[3] <= 0 || args[4] <= 0 ? 'a wheel has a radius and a width.' : undefined;
    case 'hull': return Math.min(args[3], args[4], args[8], args[9]) < 0 || args[2] === args[7] ? 'the ends of a hull are apart along z, and no size is below 0.' : undefined;
    case 'triangle': return long(cross(minus(three(args, 3), three(args)), minus(three(args, 6), three(args)))) < 0.02 ? 'triangle has no area.' : undefined;
    case 'tube': return (args[0] === args[3] && args[1] === args[4] && args[2] === args[5]) || args[6] <= 0 || args[7] < 0 ? 'use distinct ends, a positive start radius and a nonnegative end radius.' : undefined;
    default: return Math.min(args[3], args[4], args[5]) <= 0 ? 'all three dimensions must be positive.' : undefined;
  }
}

/** How it is drawn: plainly, rounded off, and rounder. */
const PLAINLY = 1, ROUNDER = 3;

/** The three numbers from the `at`th on, as they are, and in metres. */
const three = (args: readonly number[], at = 0): Place => [args[at], args[at + 1], args[at + 2]];
const metres = (args: readonly number[], at = 0): Place => [args[at] * 0.001, args[at + 1] * 0.001, args[at + 2] * 0.001];
const Z: Place = [0, 0, 1];

/** A body through sections, closed by a flat lid at both ends. A section that is one place has none. */
function body(mesh: FormWriter, rows: Place[][], how: Grid, ways: [Place, Place]): void {
  mesh.grid(rows, { around: true, ...how });
  for (const [row, way] of [[rows[0], ways[0]], [rows[rows.length - 1], ways[1]]] as const) if (long(minus(row[0], row[1])) > 1e-6) mesh.lid(row, way);
}

/** A section with cut corners, `a` and `b` metres to each side of its middle. */
const cut = (a: number, b: number, by: number): Pair[] => [[a - by, -b], [a, by - b], [a, b - by], [a - by, b], [by - a, b], [-a, b - by], [-a, by - b], [by - a, -b]];

function drawBox(mesh: FormWriter, { args, origin }: Piece, level: number): void {
  const at = plus(metres(args), origin), [w, h, d] = args.slice(3).map((mm) => mm * 0.0005), over = Math.min(w, h, d) * 0.3 < 0.012 ? Math.min(w, h, d) * 0.3 : 0.012;
  const row = (z: number, less: number): Place[] => cut(w - less, h - less, over).map(([x, y]) => plus(at, [x, y, z]));
  if (level > PLAINLY) body(mesh, [row(-d, over), row(over - d, 0), row(d - over, 0), row(d, over)], { soft: 50 }, [[0, 0, -1], Z]);
  else body(mesh, [-d, d].map((z) => ([[w, -h], [w, h], [-w, h], [-w, -h]] as const).map(([x, y]) => plus(at, [x, y, z]))), { soft: 1 }, [[0, 0, -1], Z]);
}

function drawHull(mesh: FormWriter, { args, origin }: Piece, level: number): void {
  const [front, back] = args[2] < args[7] ? [args.slice(0, 5), args.slice(5)] : [args.slice(5), args.slice(0, 5)], far = (back[2] - front[2]) * 0.001;
  const row = (t: number, less = 0): Place[] => {
    const [x, y, z, w, h] = front.map((from, i) => (from + (back[i] - from) * t) * 0.001), a = Math.max(0.0005, w / 2 - less), b = Math.max(0.0005, h / 2 - less), at = plus([x, y, z], origin);
    return cut(a, b, Math.min(a, b) * 0.56).map(([p, q]) => plus(at, [p, q, 0]));
  };
  if (level <= PLAINLY) return body(mesh, [row(0), row(1)], { soft: 50 }, [[0, 0, -1], Z]);
  const over = ([, , , w, h]: number[]) => Math.min(Math.min(w, h) * 0.0002, far * 0.22, 0.03), [a, b] = [over(front), over(back)];
  body(mesh, [row(0, a), row(a / far), row(1 - b / far), row(1, b)], { soft: 60 }, [[0, 0, -1], Z]);
}

function drawTube(mesh: FormWriter, { args, origin, finish, glow }: Piece, level: number): void {
  const start = plus(metres(args), origin), axis = minus(metres(args, 3), metres(args)), far = long(axis), way = unit(axis), [x, y, z] = way, back: Place = [-x, -y, -z];
  const [r0, r1] = [args[6] * 0.001, args[7] * 0.001], most = Math.max(r0, r1), flat = args[8] < 5;
  // Its first corner is at the z axis, turned along with it by the shortest way.
  const by = 1 / (1 + y), [side, ahead]: Place[] = y < -0.999999 ? [[-1, 0, 0], Z] : [[1 - x * x * by, -x, -x * z * by], [-x * z * by, -z, 1 - z * z * by]];
  const sides = level === PLAINLY || flat ? args[8] : Math.max(args[8], most < 0.02 ? 6 : most < 0.05 || level < ROUNDER ? 10 : 16);
  const ring = (r: number, along: number): Place[] => Array.from({ length: sides }, (_, i) => {
    const angle = (i / sides) * Math.PI * 2;
    return plus(plus(plus(start, way, along), side, Math.sin(angle) * r), ahead, Math.cos(angle) * r);
  });
  const soft = flat ? 40 : 100;
  if (level <= PLAINLY) return body(mesh, [ring(r0, 0), ring(r1, far)], { soft }, [back, way]);
  const over = (r: number) => Math.min(r * 0.24, far * 0.2, 0.008), rows: Place[][] = [];
  // Metal that widens is a pipe, and open at its wide end.
  const open = (r: number, other: number) => !glow && (finish === 'metal' || finish === 'chrome') && r >= 0.02 && r > other * 1.2;
  for (const [r, other, at, on] of [[r0, r1, 0, 1], [r1, r0, far, -1]]) {
    const end = r ? [ring(r - over(r), at), ring(r, at + over(r) * on)] : [ring(0, at)];
    if (open(r, other)) {
      const deep = at + Math.min(far * 0.6, r * 1.8) * on;
      mesh.grid([ring(r - over(r), at), ring(r * 0.8, deep)], { around: true, soft });
      mesh.lid(ring(r * 0.8, deep), on > 0 ? back : way, ['satin', 0x050507]);
    } else if (r) mesh.lid(end[0], on > 0 ? back : way);
    rows.push(...(on > 0 ? end : end.reverse()));
  }
  mesh.grid(rows, { around: true, soft: flat ? 60 : 100 });
}

function drawOval(mesh: FormWriter, { args, origin }: Piece, level: number): void {
  const at = plus(metres(args), origin), [w, h, d] = args.slice(3).map((mm) => mm * 0.0005), most = Math.max(w, h, d);
  const [sides, bands] = level === PLAINLY ? [args[6], args[7]] : level < ROUNDER || most < 0.06 ? [Math.max(args[6], 10), Math.max(args[7], 6)] : [Math.max(args[6], 16), Math.max(args[7], 9)];
  mesh.grid(Array.from({ length: bands + 1 }, (_, i) => {
    const angle = (i / bands - 0.5) * Math.PI, out = i % bands ? Math.cos(angle) : 0, up = Math.sin(angle);
    return Array.from({ length: sides }, (_, j) => { const turn = (j / sides) * Math.PI * 2; return plus(at, [Math.sin(turn) * out * w, up * h, Math.cos(turn) * out * d]); });
  }), { around: true, soft: 180 });
}

function drawGem(mesh: FormWriter, { args, origin }: Piece): void {
  const at = plus(metres(args), origin), [w, h, d] = args.slice(3).map((mm) => mm * 0.0005);
  const tip = (y: number): Place[] => Array(4).fill(plus(at, [0, y, 0])) as Place[];
  mesh.grid([tip(-h), ([[w, 0, 0], [0, 0, d], [-w, 0, 0], [0, 0, -d]] as Place[]).map((place) => plus(at, place)), tip(h)], { around: true, soft: 1 });
}

/** Seen from both sides, as every surface is. */
function drawTriangle(mesh: FormWriter, { args, origin }: Piece): void {
  const [a, b, c] = [0, 3, 6].map((i) => plus(metres(args, i), origin));
  mesh.lid([a, b, c], unit(cross(minus(b, a), minus(c, a))));
}

/** A tyre, and on each side of it a rim, a dark dish, five spokes, a hub and with more to spend a brake disc. */
function drawWheel(mesh: FormWriter, { args, origin, dye, finish, glow, joint }: Piece, level: number): void {
  const at = plus(metres(args), origin), [radius, width] = [args[3] * 0.001, args[4] * 0.001], half = width / 2, wide = half > radius * 0.42, sides = level === PLAINLY ? 16 : 24;
  const place = (out: number, across: number, angle: number): Place => plus(at, [across * half, Math.cos(angle) * out * radius, Math.sin(angle) * out * radius]);
  const ring = (out: number, across: number, many = sides): Place[] => Array.from({ length: many }, (_, i) => place(out, across, (i / many) * Math.PI * 2));
  const tyre: Pair[] = wide ? [[0.72, 0.8], [0.93, 0.98], [0.996, 0.5]] : [[0.72, 0.72], [0.91, 0.97], [1, 0]];
  const over = [...tyre, ...tyre.filter(([, across]) => across).reverse().map(([out, across]): Pair => [out, -across])], rim: Coat = [glow ? 'glow' : finish, dye];
  mesh.wear(joint, 'rubber', RUBBER);
  mesh.grid(over.map(([out, across]) => ring(out, across)), { around: true, soft: 70 });
  for (const side of [1, -1]) {
    const way: Place = [side, 0, 0];
    const spokes = Array.from({ length: 5 }, (_, i) => (i / 5) * Math.PI * 2);
    mesh.wear(joint, ...rim);
    mesh.grid([ring(0.73, 0.74 * side), ring(0.63, 0.42 * side)], { around: true, soft: 40 });
    mesh.lid(ring(0.63, 0.42 * side), way, ['satin', 0x0a0b0e]);
    const spoke = (angle: number, from: number, to: number, depth: number, less: number) => mesh.lid([place(0.1, side * depth, angle + from * 2), place(0.1, side * depth, angle + to * 2), place(0.655, side * (depth - less), angle + to), place(0.655, side * (depth - less), angle + from)], way, ['metal', STEEL]);
    if (level === PLAINLY) {
      for (const angle of spokes) spoke(angle, -0.13, 0.13, 0.62, 0.1);
      mesh.lid(ring(0.17, 0.7 * side, 6), way, ['metal', STEEL]);
      continue;
    }
    for (const angle of spokes) for (const by of [-0.15, 0.15]) spoke(angle, by - 0.055, by + 0.055, 0.62, 0.1);
    mesh.wear(joint, 'metal', STEEL);
    mesh.grid([ring(0.19, 0.5 * side, 10), ring(0.14, 0.86 * side, 10)], { around: true, soft: 60 });
    mesh.lid(ring(0.14, 0.86 * side, 10), way);
    mesh.wear(joint, 'metal', IRON);
    mesh.grid([ring(0.48, 0.7 * side, 16), ring(0.31, 0.7 * side, 16)], { around: true, soft: 40 });
  }
}

const DRAW: Record<string, (mesh: FormWriter, piece: Piece, level: number) => void> = { box: drawBox, gem: drawGem, triangle: drawTriangle, tube: drawTube, oval: drawOval, wheel: drawWheel, hull: drawHull };

function draw(mesh: FormWriter, piece: Piece, level: number): void {
  mesh.wear(piece.joint, piece.glow ? 'glow' : piece.finish, piece.dye);
  DRAW[piece.shape](mesh, piece, level);
}
/** How many triangles it takes that way. */
function cost(piece: Piece, level: number): number {
  const mesh = new FormWriter();
  draw(mesh, piece, level);
  return mesh.triangles;
}
/** How much there is to see of it: how long it is by how thick. */
function size({ shape, args }: Piece): number {
  const by = (a: number, b: number, c: number) => a * b + b * c + c * a;
  if (shape === 'wheel') return args[3] * args[3] * 8;
  if (shape === 'tube') return long(minus(three(args, 3), three(args))) * (args[6] + args[7]) * 2;
  if (shape === 'hull') return by(Math.max(args[3], args[8]), Math.max(args[4], args[9]), Math.abs(args[7] - args[2]));
  if (shape === 'triangle') return long(cross(minus(three(args, 3), three(args)), minus(three(args, 6), three(args)))) / 2;
  return by(args[3], args[4], args[5]) * (shape === 'box' ? 1 : 0.7);
}

function drawn(pieces: readonly Piece[], levels: (number | undefined)[]): BufferGeometry {
  const mesh = new FormWriter(), turns = new Set(pieces.filter(({ shape }) => shape === 'wheel').map(({ joint }) => joint));
  pieces.forEach((piece, i) => { if (levels[i] !== undefined) draw(mesh, piece, levels[i]); });
  const geometry = mesh.finish();
  occlude(geometry, (joint) => turns.has(joint));
  return geometry;
}
/** What the pieces are drawn from. */
export function drawMount(pieces: readonly Piece[]): BufferGeometry {
  const levels = pieces.map(() => PLAINLY), order = pieces.map((_, i) => i).sort((a, b) => size(pieces[b]) - size(pieces[a]));
  let left = DRAWN_TRIANGLES - pieces.reduce((sum, piece) => sum + cost(piece, PLAINLY), 0);
  for (let level = PLAINLY + 1; level <= ROUNDER; level++) for (const i of order) {
    const more = levels[i] === level - 1 ? cost(pieces[i], level) - cost(pieces[i], level - 1) : Infinity;
    if (more > left) continue;
    levels[i] = level;
    left -= more;
  }
  return drawn(pieces, levels);
}
