// How a mount is made, as its file says it: `parts`, which are shapes, and `paint`, the strokes that lie on them (../paint/Strokes). A page builds the mesh of
// it (./MountSolid, ./MountBuild) and paints its pictures (../paint) by itself, so that a few thousand bytes are all there is to a mount.
//
// IT IS DATA AND NEVER CODE, and comes from strangers. All of it goes through `compileRecipe`, a peer's bytes too, and what it may cost to build and to
// paint has limits here: so many parts, places and strokes. How much paint there may be over any one place has one of its own (../paint/Canvas).
//
// THE BYTES are written and read by the same lines (`Io`), so there is one description of them. Lengths are whole millimetres, from the ground under
// the rider. A place is told by how far it is from the one before, a colour in full when it first comes up, and a name only as a new one: what somebody
// calls their parts is not sent. How much room each number takes depends on what the ones of its kind were before it (../paint/Bits).
import * as THREE from 'three';
import { NumberOdds, Odds, Packer, Unpacker } from '../paint/Bits';
import { Dyes, FAR, LIMITS as STROKES, codeStrokes, dyeOf, hexOf, sound, strokeText, strokesOf, type Painted, type Pair, type Stroke } from '../paint/Strokes';
import { JOINTS, type JointName } from './AvatarSkeleton';
import type { Place } from './MountForms';
import { FINISHES, finishOf, type Finish } from './MountFinish';
import type { Hold, Lamp, Move, Wheel } from './MountDesign';

/** The first byte of one, after which nothing is as in the others (./MountDesign). */
export const RECIPE = 5;
export const RECIPE_BYTES = 4096;
/** The most there may be of each. */
export const LIMITS = { ...STROKES, parts: 96, stations: 16, joints: 7, wheels: 4, moves: 16, lamps: 8 } as const;

// The places in these are on the wire: append only.
export const AXES = ['pitch', 'yaw', 'roll', 'lift'] as const;
export const DRIVERS = ['time', 'distance', 'speed', 'push', 'brake', 'turn', 'slide', 'engine'] as const;
export const FORMS = ['loft', 'tube', 'turned', 'plate', 'box', 'ball'] as const;
export const SECTIONS = ['round', 'square', 'soft'] as const;
export const CAPS = ['flat', 'round'] as const;
/** What a part or a stroke of a mount may be made of. What glows is light. */
export const MADE = [...FINISHES, 'glow'] as const;
export type Made = Finish | 'glow';
const PAINT: Painted = { unit: 1, made: MADE, what: (i) => `paint ${i + 1}` };
/** How often what is painted on a turned part may come around it: so that each time begins at a side of its mesh (./MountSolid). */
export const REPEATS = [1, 2, 3, 4, 5, 6, 8, 10, 12];
/** What a loft, a tube and a plate are cut like: one that everybody knows, or its outline in hundredths of half its width and height. */
export type Section = typeof SECTIONS[number] | Pair[];
export interface Part {
  /** Which of the groups that paint is put on it belongs to. Parts of one name are one group. */
  group?: number;
  /** What it goes with: 0 is the body, then the joints, then the wheels. */
  joint: number;
  dye: number;
  made: Made;
  /** It is there once more on the other side. */
  mirror: boolean;
  form: Form;
}
export type Form =
  | { kind: 'loft' | 'tube'; knots: number[][]; section: Section; cap: typeof CAPS[number]; straight: boolean; open: boolean }
  | { kind: 'turned'; at: Place; axis: Place; profile: Pair[]; repeat: number }
  | { kind: 'plate'; outline: Pair[]; from: 'side' | 'top' | 'front'; between: Pair; bevel: number }
  | { kind: 'box' | 'ball'; at: Place; size: Place };

export interface Recipe {
  joints: THREE.Vector3[];
  wheels: Wheel[];
  moves: Move[];
  lamps: Lamp[];
  seat: THREE.Vector3;
  hands?: Hold;
  feet?: Hold;
  held: [JointName, number, number, number][];
  parts: Part[];
  paint: Stroke[];
  /** How much its edges are worn and how dusty it is, in hundredths. */
  wear: number;
  dust: number;
}

type Fields = Record<string, unknown>;
const plain = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const listed = (value: unknown, what: string): unknown[] => {
  if (!Array.isArray(value)) throw new Error(`${what} is a list.`);
  return value;
};
function known(value: unknown, keys: readonly string[], what: string): Fields {
  if (!plain(value)) throw new Error(`${what} is an object.`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${what} has no field ${key.slice(0, 24)}. Use ${keys.join(', ')}.`);
  return value;
}

/** Whether a mount is told of in this way. In any other its parts are lists (./MountDesign). */
export const isRecipe = (source: unknown): source is Fields => plain(source) && ('paint' in source || 'wheels' in source || (Array.isArray(source.parts) && source.parts.some(plain)));

/** A part or a stroke, and how many bytes it takes. */
export type Spent = readonly [what: string, bytes: number];

/** Writes a value, or reads the one that was written: each of its calls gives what whoever reads gets. What is written is checked, and what is read is so when it is made. `kind` is what tells how likely each value is. */
class Io {
  readonly bits: Packer | Unpacker;
  readonly reads: boolean;
  readonly dyes = new Dyes();
  readonly groups: string[] = [];
  /** What each part and each stroke took. */
  readonly spent: Spent[] = [];
  readonly #numbers = new Map<string, NumberOdds>();
  readonly #odds = new Map<string, Odds>();
  constructor(from?: Uint8Array) {
    this.reads = !!from;
    // The first byte says what it is, and is as it is.
    this.bits = from ? new Unpacker(from, 1) : new Packer();
  }
  get taken(): number { return this.bits instanceof Packer ? this.bits.taken : 0; }
  #number(kind: string): NumberOdds {
    let one = this.#numbers.get(kind);
    if (!one) this.#numbers.set(kind, (one = new NumberOdds()));
    return one;
  }
  #tree(kind: string, count: number, value: number): number {
    let one = this.#odds.get(kind);
    if (!one) this.#odds.set(kind, (one = new Odds(1 << count)));
    return this.bits.tree(one, count, value);
  }
  #signed(kind: string, value: number): number { return this.bits.signed(this.#number(kind), value); }
  count(kind: string, value: number): number { return this.bits.count(this.#number(kind), value); }
  whole(kind: string, value: unknown, low: number, high: number, what: string): number {
    if (!this.reads && (typeof value !== 'number' || !(value >= low && value <= high))) throw new Error(`${what} is a number from ${low} to ${high}.`);
    const whole = this.reads ? low : Math.round(value as number) || 0;
    return low < 0 ? this.#signed(kind, whole) : this.count(kind, whole - low) + low;
  }
  /** Some that are so or not. */
  flags(kind: string, ...of: boolean[]): boolean[] { return of.map((is, i) => !!this.#tree(`${kind} ${i}`, 1, Number(is))); }
  /** Which of some it is, of at most 31, and 31 for none of them. */
  index(kind: string, index: number): number { return this.#tree(kind, 5, index & 31); }
  choice<Of extends string>(kind: string, value: unknown, of: readonly Of[], what: string): Of {
    const index = this.index(kind, of.indexOf(value as Of));
    if (!(index in of)) throw new Error(`Choose ${what} from ${of.join(', ')}.`);
    return of[index];
  }
  /** Rows of `wide` numbers each, from `least` to `most` of them, each number told by how far it is from the one above. */
  rows(kind: string, value: unknown, wide: number | readonly number[], least: number, most: number, [low, high]: Pair, what: string): number[][] {
    const rows = this.reads ? [] : listed(value, what), count = most > least ? this.count(kind, rows.length) : least, widths = typeof wide === 'number' ? [wide] : wide, above: number[] = [];
    if (count < least || count > most || (!this.reads && rows.length !== count)) throw new Error(`${what} has ${least === most ? least : `${least} to ${most}`} entries, and not ${this.reads ? count : rows.length}.`);
    return Array.from({ length: count }, (_, i) => {
      const which = most === 1 ? what : `Entry ${i + 1} of ${what.replace(/^The /, 'the ')}`, row = this.reads ? [] : listed(rows[i], which);
      if (!this.reads && !widths.includes(row.length)) throw new Error(`${which} has ${widths.join(' or ')} numbers, and not ${row.length}.`);
      // The last of a row that may be left out is the same as the one before it.
      return Array.from({ length: Math.max(...widths) }, (_, k) => {
        const given = row[k] ?? row[k - 1];
        if (!this.reads && (typeof given !== 'number' || !(given >= low && given <= high))) throw new Error(`${which}: number ${k + 1} is from ${low} to ${high}.`);
        return (above[k] = (above[k] ?? 0) + this.#signed(`${kind} ${i ? 'next' : 'first'} ${k}`, this.reads ? 0 : Math.round(given as number) - (above[k] ?? 0) || 0));
      });
    });
  }
  three(kind: string, value: unknown, [low, high]: Pair, what: string): [number, number, number] {
    if (!this.reads && listed(value, what).length !== 3) throw new Error(`${what} is three numbers.`);
    return [0, 1, 2].map((i) => this.whole(`${kind} ${i}`, this.reads ? 0 : (value as unknown[])[i], low, high, what)) as [number, number, number];
  }
  dye(value: unknown, what: string): number { return this.dyes.code(this.bits, this.reads ? 0 : dyeOf(value, what)); }
}

const metres = (of: readonly number[]): THREE.Vector3 => new THREE.Vector3().fromArray(of).multiplyScalar(0.001);
const PLACE: Pair = [-FAR, FAR], SIZE: Pair = [1, FAR];

const SHAPED = { loft: ['section', 'cap', 'straight', 'open'], tube: ['section', 'cap', 'straight', 'open'], turned: ['at', 'axis', 'repeat'], plate: ['from', 'between', 'bevel'], box: [], ball: [] } as const;

/** A part's own numbers. */
function form(io: Io, source: Fields, what: string): { form: Form; mirror: boolean; finish?: Made; named: boolean; joint: number } {
  const given = io.reads ? [] : FORMS.filter((name) => name in source);
  if (!io.reads && given.length !== 1) throw new Error(`${what} has one shape: ${FORMS.join(', ')}.`);
  const [kind] = given, shaped = kind ? SHAPED[kind] : [];
  if (kind) known(source, ['name', 'joint', 'color', 'finish', 'mirror', kind, ...shaped], what);
  const own = Array.isArray(source.section);
  const which = FORMS[io.index('form', FORMS.indexOf(kind))];
  if (!which) throw new Error('no such shape');
  const [mirror, finished, named, straight, open] = io.flags(which, !!source.mirror, 'finish' in source, 'name' in source, !!source.straight, !!source.open || 'repeat' in source);
  const joint = io.index('joint', source.joint as number), finish = finished ? io.choice('finish', source.finish, MADE, `the finish of ${what}`) : undefined;
  const rest = { mirror, finish, named, joint }, at = `The ${which} of ${what}`;
  switch (which) {
    case 'loft': case 'tube': {
      const knots = io.rows(which, source[which], [4, 5], 2, LIMITS.stations, [-FAR, FAR], at);
      for (const [, , , w, h] of knots) if (Math.min(w, h) < 0) throw new Error(`${at} has no width or height below 0.`);
      if (!knots.some(([, , , w, h]) => w && h)) throw new Error(`${at} is wide somewhere.`);
      if (which === 'tube') knots.forEach((knot, i) => { if (i && Math.hypot(...[0, 1, 2].map((k) => knot[k] - knots[i - 1][k])) < 1) throw new Error(`${at} has two entries in one place.`); });
      const [first, last] = [knots[0], knots[knots.length - 1]], along = [0, 1, 2].map((k) => last[k] - first[k]), axis = [2, 1, 0].reduce((most, k) => (Math.abs(along[k]) > Math.abs(along[most]) ? k : most), 2);
      if (which === 'loft') knots.forEach((knot, i) => { if (i && (knot[axis] - knots[i - 1][axis]) * Math.sign(along[axis]) < 0.5) throw new Error(`${at} goes on along ${'xyz'[axis]} from each entry to the next. For one that bends use a tube.`); });
      const [caped, ofOwn, soft, square] = io.flags(`${which} section`, source.cap === 'round', own, (source.section ?? (which === 'loft' ? 'soft' : 'round')) === 'soft', source.section === 'square');
      if (!io.reads && 'cap' in source && !CAPS.includes(source.cap as never)) throw new Error(`Choose the cap of ${what} from ${CAPS.join(', ')}.`);
      if (!io.reads && 'section' in source && !own && !SECTIONS.includes(source.section as never)) throw new Error(`The section of ${what} is ${SECTIONS.join(', ')}, or a list of places.`);
      const section = ofOwn ? (io.rows('section', source.section, 2, open ? 2 : 3, LIMITS.stations, [-100, 100], `The section of ${what}`) as unknown as Pair[]) : square ? 'square' : soft ? 'soft' : 'round';
      return { ...rest, form: { kind: which, knots, section, cap: caped ? 'round' : 'flat', straight, open } };
    }
    case 'turned': {
      const profile = io.rows(which, source.turned, 2, 2, LIMITS.places, PLACE, at) as unknown as Pair[];
      if (profile.some(([out]) => out < 0) || !profile.some(([out]) => out > 0)) throw new Error(`${at} goes out from its axis, and never beyond it: the first number of each entry is 0 or more.`);
      profile.forEach(([out, along], i) => { if (i && Math.hypot(out - profile[i - 1][0], along - profile[i - 1][1]) < 0.5) throw new Error(`${at} has two entries in one place.`); });
      const middle = io.three('at', source.at, PLACE, `The at of ${what}`), axis = io.three('axis', source.axis ?? [0, 1, 0], [-100, 100], `The axis of ${what}`);
      if (!Math.hypot(...axis)) throw new Error(`The axis of ${what} goes somewhere.`);
      const repeat = open ? io.whole('repeat', source.repeat, 1, 24, `The repeat of ${what}`) : 1;
      if (!REPEATS.includes(repeat)) throw new Error(`The repeat of ${what} is one of ${REPEATS.join(', ')}.`);
      return { ...rest, form: { kind: which, at: middle, axis, profile, repeat } };
    }
    case 'plate': {
      const outline = io.rows(which, source.plate, 2, 3, LIMITS.places, PLACE, at) as unknown as Pair[], from = io.choice('from', source.from ?? 'side', ['side', 'top', 'front'] as const, `the from of ${what}`);
      const [between] = io.rows('between', [source.between], 2, 1, 1, PLACE, `The between of ${what}`) as unknown as Pair[], bevel = io.whole('bevel', source.bevel ?? 0, 0, 200, `The bevel of ${what}`);
      if (Math.abs(area(outline)) < 1) throw new Error(`${at} has no area.`);
      if (between[0] === between[1]) throw new Error(`The between of ${what} is where it begins and where it ends.`);
      return { ...rest, form: { kind: which, outline, from, between, bevel } };
    }
    default: {
      const six = source[which] as unknown[];
      if (!io.reads && listed(six, at).length !== 6) throw new Error(`${at} is x, y, z, width, height, depth.`);
      return { ...rest, form: { kind: which, at: io.three('middle', io.reads ? 0 : six.slice(0, 3), PLACE, at), size: io.three('size', io.reads ? 0 : six.slice(3), SIZE, at) } };
    }
  }
}
/** Twice the area of an outline, below 0 if it goes the other way around. */
export const area = (outline: readonly Pair[]): number => outline.reduce((sum, [x, y], i) => { const [u, v] = outline[(i + 1) % outline.length]; return sum + x * v - y * u; }, 0);

/** All of a mount, one way or the other. */
function whole(io: Io, source: Fields): Recipe {
  const count = (of: unknown[], most: number, what: string) => {
    const many = io.count(what, of.length);
    if (many > most) throw new Error(`Use at most ${most} ${what}, and not ${many}.`);
    return many;
  };
  const entries = (value: unknown, what: string) => Object.entries(io.reads || value === undefined ? {} : plain(value) ? value : listed(undefined, `${what} is an object by name, and`)) as [string, unknown][];
  const joints = entries(source.joints, 'joints'), wheels = entries(source.wheels, 'wheels'), names = ['body', ...joints.map(([name]) => name)], all = [...names, ...wheels.map(([name]) => name)];
  if (new Set(all).size < all.length) throw new Error('Each joint and each wheel has a name of its own, and none is called body.');
  const jointAt = (value: unknown, of: string[], what: string) => {
    const index = of.indexOf(value as string);
    if (!io.reads && index < 0) throw new Error(`Choose the joint of ${what} from ${of.join(', ')}.`);
    return index;
  };
  const rests = [new THREE.Vector3(), ...Array.from({ length: count(joints, LIMITS.joints, 'joints') }, (_, i) => metres(io.three('rest', joints[i]?.[1], PLACE, `The joint ${joints[i]?.[0]}`)))];
  const joint = (value: unknown, of: string[], what: string, most: number) => {
    const index = io.index('on', jointAt(value, of, what));
    if (index >= most) throw new Error(`${what} is of no joint.`);
    return index;
  };
  /** A place on a joint, told from the ground as all are, and how far it is from there. */
  const held = (value: unknown, what: string): Hold => {
    if (!io.reads && listed(value, what).length !== 4) throw new Error(`${what} is a joint and three numbers.`);
    const [name, ...numbers] = io.reads ? [] : (value as unknown[]), on = joint(name, names, what, rests.length);
    return { joint: on, at: metres(io.three('held', numbers, PLACE, what)).sub(rests[on]) };
  };
  const rolling = Array.from({ length: count(wheels, LIMITS.wheels, 'wheels') }, (_, i): Wheel => {
    const [name, value] = wheels[i] ?? [], what = `The wheel ${name}`;
    if (!io.reads && listed(value, what).length !== 6) throw new Error(`${what} is a joint, x, y, z, radius and width.`);
    const [on, x, y, z, radius, width] = io.reads ? [] : (value as unknown[]), { joint: hub, at } = held([on, x, y, z], what);
    return { joint: hub, bone: rests.length + i, at, radius: io.whole('radius', radius, 20, FAR, `${what}'s radius`) * 0.001, width: io.whole('width', width, 1, FAR, `${what}'s width`) * 0.001 };
  });
  const moved = source.moves === undefined ? [] : listed(source.moves, 'moves'), moves = Array.from({ length: count(moved, LIMITS.moves, 'moves') }, (_, i): Move => {
    const what = `Move ${i + 1}`, [name, axis, driver, amount] = io.reads ? [] : listed(moved[i], what);
    return { joint: joint(name, names, what, rests.length), axis: io.choice('moves', axis, AXES, `the axis of ${what}`), driver: io.choice('driver', driver, DRIVERS, `the driver of ${what}`), amount: io.whole('amount', amount, -1000, 1000, `${what}'s amount`) };
  });
  const lamp = source.lamps === undefined ? [] : listed(source.lamps, 'lamps'), lamps = Array.from({ length: count(lamp, LIMITS.lamps, 'lamps') }, (_, i): Lamp => {
    const what = `Lamp ${i + 1}`, one = io.reads ? [] : listed(lamp[i], what);
    if (!io.reads && one.length !== 6) throw new Error(`${what} is a joint, x, y, z, a colour and how large it is.`);
    return { ...held(one.slice(0, 4), what), color: new THREE.Color(io.dye(one[4], `The colour of ${what}`)), size: io.whole('lamp', one[5], 1, 1000, `The size of ${what}`) * 0.001 };
  });
  const rider = io.reads || source.rider === undefined ? {} : known(source.rider, ['seat', 'hands', 'feet', 'joints'], 'rider'), [hands, feet] = io.flags('holds', !!rider.hands, !!rider.feet);
  const seat = metres(io.three('seat', rider.seat ?? [0, 0, 0], PLACE, 'The seat')), holds = [hands && held(rider.hands, 'The hands'), feet && held(rider.feet, 'The feet')];
  const posed = entries(rider.joints, 'The joints of rider'), pose = Array.from({ length: count(posed, JOINTS.length, 'joints of rider') }, (_, i): Recipe['held'][number] => {
    const name = io.choice('posed', posed[i]?.[0], JOINTS, 'the joints of rider'), [x, y, z] = io.three('pose', posed[i]?.[1], [-360, 360], `The rider's ${name}`).map(THREE.MathUtils.degToRad);
    return [name, x, y, z];
  });
  const wear = io.whole('wear', source.wear ?? 30, 0, 100, 'wear'), dust = io.whole('dust', source.dust ?? 20, 0, 100, 'dust');

  const made = io.reads ? [] : listed(source.parts, 'parts');
  if (!io.reads && !made.length) throw new Error('Expected a nonempty list of parts.');
  const parts = Array.from({ length: count(made, LIMITS.parts, 'parts') }, (_, i): Part => {
    const one = io.reads ? {} : made[i], called = plain(one) && typeof one.name === 'string' ? `part ${i + 1} (${one.name.slice(0, 24)})` : `part ${i + 1}`;
    if (!plain(one)) throw new Error(`${called} is an object with a shape. Lists are of the older kind of mount, which has neither paint nor wheels.`);
    if ('name' in one && typeof one.name !== 'string') throw new Error(`The name of ${called} is a text.`);
    // A finish that its colour has anyway takes no room.
    const before = io.taken, { finish: worn, ...bare } = one, said = typeof one.color === 'string' && worn === finishOf(parseInt(one.color.slice(1), 16)) ? bare : one;
    const { form: shape, mirror, finish, named, joint: on } = form(io, { ...said, joint: jointAt(one.joint ?? 'body', all, called) }, called);
    if (on >= rests.length + rolling.length) throw new Error(`${called} is of no joint.`);
    const dye = io.dye(one.color, `The color of ${called}`);
    let group: number | undefined;
    if (named) {
      // How many names ago it came up, and 0 for one that has not.
      const at = io.groups.indexOf(one.name as string), back = io.count('name', at < 0 ? 0 : io.groups.length - at);
      if (back > io.groups.length) throw new Error('no such name');
      group = io.groups.length - back;
      if (!back) io.groups.push(io.reads ? `p${group}` : (one.name as string));
    }
    io.spent.push([called, io.taken - before]);
    return { group, joint: on, dye, made: finish ?? finishOf(dye), mirror, form: shape };
  });
  let before = io.taken;
  const paint = codeStrokes(io.bits, io.dyes, io.reads ? undefined : strokesOf(source.paint ?? [], io.groups, PAINT), (i, { on, place }) => {
    io.spent.push([`paint ${i + 1} (${on ? on.map((group) => io.groups[group]).join(', ').slice(0, 24) : 'everything'}, ${place})`, io.taken - before]);
    before = io.taken;
  });
  if (!paint.every((stroke) => sound(stroke, io.groups.length, PAINT.unit))) throw new Error('no such paint');
  return { joints: rests, wheels: rolling, moves, lamps, seat, hands: holds[0] || undefined, feet: holds[1] || undefined, held: pose, parts, paint, wear, dust };
}

/** Checks one and packs it. Whatever a peer sends goes through here too. */
export function compileRecipe(source: Fields): { recipe: Recipe; bytes: Uint8Array; spent: Spent[] } {
  known(source, ['joints', 'wheels', 'parts', 'paint', 'wear', 'dust', 'moves', 'lamps', 'rider'], 'the mount');
  const io = new Io(), recipe = whole(io, source), { spent } = io, bytes = Uint8Array.of(RECIPE, ...(io.bits as Packer).bytes());
  if (bytes.length > RECIPE_BYTES) {
    const dear = [...spent].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([what, many]) => `${what} ${Math.round(many)}`);
    throw new Error(`${bytes.length} / ${RECIPE_BYTES} packed bytes. Use fewer parts, strokes or places. The most take ${dear.join('; ')}.`, { cause: spent });
  }
  return { recipe, bytes, spent };
}

/** The file of a packed one: what its parts were called is not in there. It throws if it is none, or goes on after its end. Whether it says what it says as it would be packed is for whoever packs it again. */
export function unpackRecipe(bytes: Uint8Array): Fields {
  const io = new Io(bytes), { joints, wheels, moves, lamps, seat, hands, feet, held, parts, paint, wear, dust } = whole(io, {});
  if (bytes[0] !== RECIPE || (io.bits as Unpacker).beyond > 8) throw new Error('cut short');
  const mm = (at: THREE.Vector3): number[] => at.toArray().map((far) => Math.round(far * 1000)), names = joints.map((_, i) => (i ? `j${i}` : 'body'));
  const from = ({ joint, at }: Hold) => [names[joint], ...mm(at.clone().add(joints[joint]))];
  const all = [...names, ...wheels.map((_, i) => `w${i}`)];
  return {
    joints: Object.fromEntries(joints.slice(1).map((at, i) => [names[i + 1], mm(at)])), wheels: Object.fromEntries(wheels.map((one, i) => [all[names.length + i], [...from(one), Math.round(one.radius * 1000), Math.round(one.width * 1000)]])),
    moves: moves.map(({ joint, axis, driver, amount }) => [names[joint], axis, driver, amount]), lamps: lamps.map((one) => [...from(one), hexOf(one.color.getHex()), Math.round(one.size * 1000)]),
    rider: { seat: mm(seat), ...(hands && { hands: from(hands) }), ...(feet && { feet: from(feet) }), joints: Object.fromEntries(held.map(([name, ...turn]) => [name, turn.map((by) => Math.round(THREE.MathUtils.radToDeg(by)))])) },
    wear, dust,
    parts: parts.map(({ group, joint, dye, made, mirror, form: shape }) => ({ ...(group !== undefined && { name: io.groups[group] }), joint: all[joint], color: hexOf(dye), finish: made, mirror, ...shapeOf(shape) })),
    paint: paint.map((stroke) => strokeText(stroke, io.groups)),
  };
}
function shapeOf(form: Form): Fields {
  switch (form.kind) {
    case 'loft': case 'tube': return { [form.kind]: form.knots, section: form.section, cap: form.cap, straight: form.straight, open: form.open };
    case 'turned': return { turned: form.profile, at: form.at, axis: form.axis, ...(form.repeat > 1 && { repeat: form.repeat }) };
    case 'plate': return { plate: form.outline, from: form.from, between: form.between, bevel: form.bevel };
    default: return { [form.kind]: [...form.at, ...form.size] };
  }
}
