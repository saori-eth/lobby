// What an avatar and a mount are painted with: a list of strokes, each with a colour, a finish or a height, that lie one over the other. An author writes
// them as a list of objects (`strokesOf`), a file has them packed (`codeStrokes`), and every page paints them by itself (./Canvas, ./Painter).
//
// Lengths are millimetres where an author writes them, and whole numbers of units everywhere else. An avatar has four units to a millimetre, which is as
// fine as an eye has to be drawn, and a mount has one.
//
// THEY ARE DATA AND NEVER CODE, and most come from strangers: what is read out of a file goes through `sound`, and how much paint there may be over any
// one place has a limit of its own (./Canvas).
import { NumberOdds, Odds, type Bits } from './Bits';

/** The most there may be of each. */
export const LIMITS = { paint: 160, places: 24, letters: 8, groups: 32 } as const;
/** How far anything may be from where its wearer stands or its rider would, in millimetres. */
export const FAR = 2500;
/** How far a stroke may stand out, how wide its edge may be and how far around a part it may go, in units and in hundredths. */
const RAISE = 100, SOFT = 1000, AROUND = 400;

// The places in these are in every file: append only.
export const SIDES = ['side', 'right', 'left', 'top', 'bottom', 'front', 'back', 'around'] as const;
export const PLACES = ['whole', 'line', 'area', 'ring', 'disc', 'text'] as const;
/** What a part or a stroke may be made of. What glows is light. A mount has neither cloth nor skin. */
export const MADE = ['paint', 'satin', 'metal', 'chrome', 'rubber', 'leather', 'carbon', 'glass', 'glow', 'cloth', 'skin'] as const;
export type Made = typeof MADE[number];
/** What a text is written with. */
export const LETTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+./!?:# ';

export type Pair = readonly [number, number];
export interface Stroke {
  /** On which groups it goes, or on all there is. */
  on?: number[];
  from: typeof SIDES[number];
  place: typeof PLACES[number];
  /** The places of a line or an area, or a middle and how far around it. For a text where it begins, how high it is and how far it is turned. Around a part a place is a hundredth of the way around it, and how far along: a length on an avatar, and a hundredth of its length on a mount. */
  at: number[][];
  text: string;
  /** How wide a line is, or the border of what is not one. */
  width?: number;
  dye?: number;
  made?: Made;
  /** How far it stands out, or in. */
  raise: number;
  /** How far its edge goes over, how much of it there is and how patchy it is, both in hundredths. */
  soft: number;
  strength: number;
  patchy: number;
  /** From how far to how far away along the way it is painted it goes: of what lies behind each other only some gets it. From the side it is how far from the middle. */
  between?: Pair;
  /** It comes in marks, so long and so wide, one `every` so far, or so many `times`. */
  marks?: { long: number; wide: number; every: number; times: number };
  /** It comes in bars: how far apart they are, how wide each is, and how far they are turned, in degrees. */
  ribs?: readonly [number, number, number];
  /** What it goes over into at its other end, if not into nothing, and which way that is, in degrees. */
  fade?: { dye?: number; degrees: number };
  /** Its line goes through its places without a corner, its marks have none, and it is there on both sides. */
  smooth: boolean;
  round: boolean;
  mirror: boolean;
}

/** Whose strokes they are: how many units a millimetre has, what they may be made of, and what one is called in a mistake. */
export interface Painted { unit: number; made: readonly Made[]; what(i: number): string }

type Fields = Record<string, unknown>;
const KEYS = ['on', 'from', 'line', 'area', 'ring', 'disc', 'text', 'between', 'width', 'color', 'finish', 'raise', 'soft', 'strength', 'patchy', 'marks', 'every', 'times', 'ribs', 'fade', 'smooth', 'round', 'mirror'];
/** How many places each has at least and at most, and how many numbers each of those. */
const SHAPES = { whole: [0, 0, 0], line: [2, LIMITS.places, 2], area: [3, LIMITS.places, 2], ring: [1, 1, 3], disc: [1, 1, 3], text: [1, 1, 4] } as const;

export const dyeOf = (color: unknown, what: string): number => {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`${what} is a colour like #d5273a.`);
  return parseInt(color.slice(1), 16);
};
export const hexOf = (dye: number): string => `#${dye.toString(16).padStart(6, '0')}`;

/** One stroke of an author's. Each of its mistakes is told in words. */
function strokeOf(source: unknown, groups: readonly string[], what: string, { unit, made: finishes }: Painted): Stroke {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error(`${what} is an object.`);
  const from = source as Fields, has = (key: string) => key in from, least = 1 / unit;
  for (const key of Object.keys(from)) if (!KEYS.includes(key)) throw new Error(`${what} has no field ${key.slice(0, 24)}. Use ${KEYS.join(', ')}.`);
  const number = (value: unknown, low: number, high: number, name: string, unit = 1): number => {
    if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Error(`The ${name} of ${what} is a number from ${low} to ${high}.`);
    return Math.round(value * unit) || 0;
  };
  const long = (value: unknown, name: string, low = -FAR) => number(value, low, FAR, name, unit);
  const row = (value: unknown, count: number, name: string): unknown[] => {
    if (!Array.isArray(value) || value.length !== count) throw new Error(`The ${name} of ${what} has ${count} numbers${name === 'line' || name === 'area' ? ' in each entry' : ''}.`);
    return value;
  };

  const side = (from.from ?? 'side') as Stroke['from'], over = (value: unknown, name: string) => (side === 'around' ? number(value, -AROUND, AROUND, name) : long(value, name)), given = PLACES.filter((name) => has(name));
  if (!SIDES.includes(side)) throw new Error(`Choose the from of ${what} from ${SIDES.join(', ')}.`);
  if (given.length > 1) throw new Error(`${what} is one of ${PLACES.slice(1).join(', ')}, or none of them for all of the part.`);
  const place = given[0] ?? 'whole';
  const on = has('on') ? ([from.on].flat() as unknown[]).map((name) => {
    const at = groups.indexOf(name as string);
    if (at < 0) throw new Error(`${what}: no part has the name ${String(name).slice(0, 24)}. There are ${groups.join(', ')}.`);
    return at;
  }) : undefined;
  if (on && (!on.length || on.length > LIMITS.groups)) throw new Error(`${what} is on 1 to ${LIMITS.groups} parts.`);

  let at: number[][] = [], text = '';
  if (place === 'line' || place === 'area') {
    const [few, most] = SHAPES[place], all = from[place];
    if (!Array.isArray(all) || all.length < few || all.length > most) throw new Error(`The ${place} of ${what} has ${few} to ${most} places.`);
    at = all.map((one) => { const [x, y] = row(one, 2, place); return [over(x, place), long(y, place)]; });
  } else if (place === 'ring' || place === 'disc') {
    const [x, y, out] = row(from[place], 3, place);
    at = [[over(x, place), long(y, place), long(out, `size of the ${place}`, least)]];
  } else if (place === 'text') {
    const [said, x, y, high, degrees = 0] = Array.isArray(from.text) ? from.text as unknown[] : [];
    text = String(said).toUpperCase();
    if (typeof said !== 'string' || !said.length || said.length > LIMITS.letters || [...text].some((letter) => !LETTERS.includes(letter))) throw new Error(`${what} writes 1 to ${LIMITS.letters} of ${LETTERS}`);
    at = [[over(x, 'text'), long(y, 'text'), long(high, 'height of the text', least), number(degrees, -360, 360, 'turn of the text')]];
  }

  const width = has('width') ? long(from.width, 'width', least) : undefined, dye = has('color') ? dyeOf(from.color, `The color of ${what}`) : undefined, made = from.finish as Made | undefined;
  if (made !== undefined && !finishes.includes(made)) throw new Error(`Choose the finish of ${what} from ${finishes.join(', ')}.`);
  const raise = number(from.raise ?? 0, -RAISE / unit, RAISE / unit, 'raise', unit), soft = number(from.soft ?? 0, 0, SOFT / unit, 'soft', unit), strength = number(from.strength ?? 100, 0, 100, 'strength'), patchy = number(from.patchy ?? 0, 0, 100, 'patchy');
  const between = has('between') ? (row(from.between, 2, 'between').map((one) => long(one, 'between')).sort((a, b) => a - b) as unknown as Pair) : undefined;
  let marks: Stroke['marks'], ribs: Stroke['ribs'], fade: Stroke['fade'];
  if (has('marks')) {
    const [size, wide] = row(from.marks, 2, 'marks');
    if (has('every') === has('times')) throw new Error(`${what} has marks, so say how far apart they are with every, or how many there are with times.`);
    if (place === 'whole' || place === 'text' || place === 'disc') throw new Error(`${what} has marks, which go along a line, a ring or the edge of an area.`);
    marks = { long: long(size, 'marks', least), wide: long(wide, 'marks', least), every: has('every') ? long(from.every, 'every', least) : 0, times: has('times') ? number(from.times, 1, 1000, 'times') : 0 };
  } else if (has('every') || has('times')) throw new Error(`${what} has every or times, but no marks.`);
  if (has('ribs')) {
    const [apart, wide, degrees = 0] = Array.isArray(from.ribs) ? from.ribs as unknown[] : [];
    if (wide === undefined) throw new Error(`The ribs of ${what} are how far apart they are, how wide each is, and how far they are turned.`);
    ribs = [long(apart, 'ribs', least), long(wide, 'ribs', least), number(degrees, -360, 360, 'turn of the ribs')];
  }
  if (has('fade')) {
    const [into, degrees = 0] = [from.fade].flat() as unknown[];
    fade = { dye: into === 'none' ? undefined : dyeOf(into, `What ${what} fades into, if not "none",`), degrees: number(degrees, -360, 360, 'fade') };
  }
  if (dye === undefined && !made && !raise) throw new Error(`${what} changes nothing: give it a color, a finish or a raise.`);
  if (width === undefined && (place === 'line' || place === 'ring') && !marks) throw new Error(`${what} is a ${place}, so say its width.`);
  return { on, from: side, place, at, text, width, dye, made, raise, soft, strength, patchy, between, marks, ribs, fade, smooth: !!from.smooth, round: !!from.round, mirror: !!from.mirror };
}

/** The strokes that an author wrote, for parts of these names. */
export function strokesOf(source: unknown, groups: readonly string[], whose: Painted): Stroke[] {
  if (!Array.isArray(source)) throw new Error('The paint is a list of strokes.');
  if (source.length > LIMITS.paint) throw new Error(`Use at most ${LIMITS.paint} strokes, and not ${source.length}.`);
  return source.map((one, i) => strokeOf(one, groups, whose.what(i), whose));
}

/** A stroke as an author writes it, whose unit is a millimetre. */
export const strokeText = ({ on, from, place, at, text, width, dye, made, raise, soft, strength, patchy, between, marks, ribs, fade, smooth, round, mirror }: Stroke, groups: readonly string[]): Fields => ({
  ...(on && { on: on.map((group) => groups[group]) }), from, ...(place === 'text' ? { text: [text, ...at[0]] } : place === 'ring' || place === 'disc' ? { [place]: at[0] } : place !== 'whole' && { [place]: at }),
  ...(width !== undefined && { width }), ...(dye !== undefined && { color: hexOf(dye) }), ...(made && { finish: made }), ...(raise && { raise }), ...(soft && { soft }), ...(strength < 100 && { strength }), ...(patchy && { patchy }), ...(between && { between }),
  ...(marks && { marks: [marks.long, marks.wide], ...(marks.times ? { times: marks.times } : { every: marks.every }) }), ...(ribs && { ribs }), ...(fade && { fade: [fade.dye === undefined ? 'none' : hexOf(fade.dye), fade.degrees] }), smooth, round, mirror,
});

/** The colours of a file, each told in full when it first comes up. */
export class Dyes {
  readonly #known: number[] = [];
  readonly #which = new NumberOdds();
  readonly #digits = [0, 1, 2].map(() => new Odds(256));
  code(io: Bits, dye = 0): number {
    const at = this.#known.indexOf(dye), which = io.count(this.#which, at < 0 ? this.#known.length : at);
    if (which < this.#known.length) return this.#known[which];
    const all = this.#digits.reduce((sum, odds, i) => sum * 256 + io.tree(odds, 8, (dye >> (16 - i * 8)) & 255), 0);
    this.#known.push(all);
    return all;
  }
}

const FLAGS = ['width', 'dye', 'made', 'raise', 'soft', 'strength', 'patchy', 'between', 'marks', 'ribs', 'fade', 'on'] as const;
const SWITCHES = ['smooth', 'round', 'mirror'] as const;

/** Writes the strokes of a file, or reads them. `told` hears of each once it is written. */
export function codeStrokes(io: Bits, dyes: Dyes, strokes: readonly Stroke[] = [], told?: (i: number, stroke: Stroke) => void): Stroke[] {
  const flags = new Odds((FLAGS.length + SWITCHES.length + 2) * PLACES.length), sides = new Odds(8), places = new Odds(8 * 8), finishes = new Odds(16), letters = new Odds(64), numbers = new Map<string, NumberOdds>();
  const odds = (name: string): NumberOdds => { let one = numbers.get(name); if (!one) numbers.set(name, (one = new NumberOdds())); return one; };
  const count = (name: string, value = 0) => io.count(odds(name), value), signed = (name: string, value = 0) => io.signed(odds(name), value);
  /** Each colour of numbers from the one before it. What comes first is told by where the last stroke was. */
  let last = [0, 0];
  const total = Math.min(LIMITS.paint, count('strokes', strokes.length)), out: Stroke[] = [];
  for (let n = 0; n < total; n++) {
    const one = strokes[n], from = SIDES[io.tree(sides, 3, one && SIDES.indexOf(one.from))], kind = Math.min(PLACES.length - 1, io.tree(places, 3, one && PLACES.indexOf(one.place), SIDES.indexOf(from) * 8)), place = PLACES[kind];
    let flag = kind * (FLAGS.length + SWITCHES.length + 2);
    const is = (yes: boolean): boolean => !!io.bit(flags, flag++, Number(yes));
    const has = Object.fromEntries(FLAGS.map((name) => [name, is(!!one && (name === 'strength' ? one.strength !== 100 : name === 'dye' || name === 'width' ? one[name] !== undefined : !!one[name]))])) as Record<typeof FLAGS[number], boolean>;
    const [smooth, round, mirror] = SWITCHES.map((name) => is(!!one?.[name])), times = is(!!one?.marks?.times), into = is(one?.fade?.dye !== undefined);
    const on = has.on ? Array.from({ length: Math.min(LIMITS.groups, count('groups', one?.on?.length) || 1) }, (_, i) => count('group', one?.on?.[i])) : undefined;
    const [, most, wide] = SHAPES[place], rows = most > 1 ? Math.min(most, count(`${place} places`, one?.at.length)) : most;
    const at: number[][] = [];
    for (let i = 0; i < rows; i++) {
      const given = one?.at[i] ?? [], before = i ? at[i - 1] : from === 'around' ? [0, last[1]] : last, name = i ? 'next' : 'first';
      const next = [0, 1].map((k) => before[k] + signed(`${name} ${k}`, (given[k] ?? 0) - before[k]));
      if (wide > 2) next.push(count('out', given[2]));
      if (wide > 3) next.push(signed('turn', given[3]));
      at.push(next);
    }
    if (rows) last = at[0].slice(0, 2);
    const text = place === 'text' ? Array.from({ length: Math.min(LIMITS.letters, count('letters', one?.text.length)) }, (_, i) => LETTERS[io.tree(letters, 6, one && LETTERS.indexOf(one.text[i]))] ?? ' ').join('') : '';
    const marked = one?.marks, bars = one?.ribs;
    out.push({
      on, from, place, at, text, smooth, round, mirror,
      width: has.width ? count('width', one?.width) : undefined,
      dye: has.dye ? dyes.code(io, one?.dye) : undefined,
      made: has.made ? MADE[Math.min(MADE.length - 1, io.tree(finishes, 4, one?.made && MADE.indexOf(one.made)))] : undefined,
      raise: has.raise ? signed('raise', one?.raise) : 0,
      soft: has.soft ? count('soft', one?.soft) : 0,
      strength: has.strength ? count('strength', one?.strength) : 100,
      patchy: has.patchy ? count('patchy', one?.patchy) : 0,
      between: has.between ? [signed('low', one?.between?.[0]), signed('high', one?.between?.[1])] : undefined,
      marks: has.marks ? { long: count('long', marked?.long), wide: count('across', marked?.wide), every: times ? 0 : count('every', marked?.every), times: times ? count('times', marked?.times) : 0 } : undefined,
      ribs: has.ribs ? [count('apart', bars?.[0]), count('bar', bars?.[1]), signed('lean', bars?.[2])] : undefined,
      fade: has.fade ? { dye: into ? dyes.code(io, one?.fade?.dye) : undefined, degrees: signed('degrees', one?.fade?.degrees) } : undefined,
    });
    told?.(n, out[n]);
  }
  return out;
}

/** Whether what was read is a stroke that an author could have written. */
export function sound({ on, from, place, at, text, width, dye, made, raise, soft, strength, patchy, between, marks, ribs, fade }: Stroke, groups: number, unit: number): boolean {
  const within = (value: number, low: number, high: number) => value >= low && value <= high, [least] = SHAPES[place], far = FAR * unit;
  return at.length >= least && at.every(([x, y, out, turn]) => (from === 'around' ? within(x, -AROUND, AROUND) : within(x, -far, far)) && within(y, -far, far) && (out === undefined || within(out, 1, far)) && (turn === undefined || within(turn, -360, 360)))
    && (!on || on.every((group) => group < groups)) && (place !== 'text' || text.length > 0)
    && (width === undefined ? (place !== 'line' && place !== 'ring') || !!marks : within(width, 1, far)) && (dye !== undefined || !!made || !!raise)
    && within(raise, -RAISE, RAISE) && within(soft, 0, SOFT) && within(strength, 0, 100) && within(patchy, 0, 100)
    && (!between || (between[0] <= between[1] && within(between[0], -far, far) && within(between[1], -far, far)))
    && (!marks || (place !== 'whole' && place !== 'text' && place !== 'disc' && within(marks.long, 1, far) && within(marks.wide, 1, far) && (marks.times ? within(marks.times, 1, 1000) : within(marks.every, 1, far))))
    && (!ribs || (within(ribs[0], 1, far) && within(ribs[1], 1, far) && within(ribs[2], -360, 360))) && (!fade || within(fade.degrees, -360, 360));
}
