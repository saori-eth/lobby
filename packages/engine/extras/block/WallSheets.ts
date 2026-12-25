// What the walls of a block are painted with: a few sheets, each so many metres wide and high, that go over its solids again and again like wallpaper, or once over each side. A sheet is a
// list of strokes as an avatar and a mount have them (../paint/Strokes), with lengths in centimetres. So a block sends some hundreds of bytes and no picture, and every page paints
// it by itself, with the same painter.
//
// An author writes a sheet as an object (`mesh.sheet` of ../../sandbox/inside/writer.js), which leaves the sandbox as text (`sheetsOf`). In the drawing that a host publishes the sheets are
// packed (./ExteriorDetail). A shape says which sheet it has (./ExteriorShapes).
//
// THEY COME FROM STRANGERS, either way: `sheetsOf` says what is wrong in words, and `unpackWalls` gives nothing if anything is.
import { NumberOdds, Odds, Packer, Unpacker, type Bits } from '../paint/Bits';
import { Dyes, LIMITS, MADE, codeStrokes, dyeOf, sound, strokesOf, type Made, type Painted, type Stroke } from '../paint/Strokes';

/** So many sheets a block may have, so long may they be once they are packed, and so wide and high may one be, in centimetres. */
export const SHEETS = 5, WALL_BYTES = 4096, LEAST = 10, MOST = 2500;
/** What a shape may be made of, as ../../sandbox/inside/writer.js has them, and which of them are windows. */
const FAR = ['matte', 'metal', 'glass', 'emissive', 'windows'], WINDOWS = 4;
/** What a stroke of a sheet may be made of: what a mount may. */
const FINISH: readonly Made[] = MADE.filter((made) => made !== 'cloth' && made !== 'skin');

export interface WallSheet {
  /** In centimetres. */
  wide: number; high: number;
  /** Whether it goes once over each side of a solid, and not on and on. */
  once: boolean;
  /** Whether what glows on it are windows: then some of them are lit and others not, as in every wall of windows, and all in the colour of their solid. */
  windows: boolean;
  /** What is under the strokes. */
  dye: number; made: Made;
  strokes: Stroke[];
}

type Fields = Record<string, unknown>;
const FIELDS = ['size', 'once', 'far', 'color', 'finish', 'paint'], NOT_HERE = ['on', 'from', 'between', 'mirror'];

/** The sheets as their author wrote them, a list in JSON. Each mistake is told in words. */
export function sheetsOf(text: string): WallSheet[] {
  let all: unknown;
  try { all = JSON.parse(text); } catch { throw Error('the sheets cannot be read'); }
  if (!Array.isArray(all) || all.length > SHEETS) throw Error(`an outside has at most ${SHEETS} sheets`);
  const sheets = all.map((source: unknown, n): WallSheet => {
    const what = `sheet ${n + 1}`;
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw Error(`${what} is an object`);
    const { size, once = false, far = 'matte', color, finish = 'paint', paint = [] } = source as Fields;
    for (const key of Object.keys(source)) if (!FIELDS.includes(key)) throw Error(`${what} has no field ${key.slice(0, 24)}: use ${FIELDS.join(', ')}`);
    const [wide, high] = Array.isArray(size) && size.length === 2 ? size.map((metres: unknown) => (typeof metres === 'number' ? Math.round(metres * 100) : NaN)) : [];
    if (![wide, high].every((side) => side >= LEAST && side <= MOST)) throw Error(`the size of ${what} is how wide and how high it is in metres, each from ${LEAST / 100} to ${MOST / 100}`);
    if (typeof once !== 'boolean') throw Error(`the once of ${what} is true or false`);
    if (!FAR.includes(far as string)) throw Error(`choose the far of ${what} from ${FAR.join(', ')}`);
    if (!FINISH.includes(finish as Made)) throw Error(`choose the finish of ${what} from ${FINISH.join(', ')}`);
    const painted: Painted = { unit: 1, made: FINISH, what: (i) => `stroke ${i + 1} of ${what}` };
    if (Array.isArray(paint)) for (const [i, stroke] of paint.entries()) for (const key of NOT_HERE) if (stroke && typeof stroke === 'object' && key in stroke) throw Error(`${painted.what(i)} has no ${key}: a sheet is flat and has one side`);
    // It lies where it is seen from: x to the right and y up.
    const strokes = strokesOf(Array.isArray(paint) ? paint.map((stroke: unknown) => (stroke && typeof stroke === 'object' && !Array.isArray(stroke) ? { ...stroke, from: 'back' } : stroke)) : paint, [], painted);
    return { wide, high, once, windows: FAR.indexOf(far as string) === WINDOWS, dye: dyeOf(color, `the color of ${what}`), made: finish as Made, strokes };
  });
  const many = sheets.reduce((sum, { strokes }) => sum + strokes.length, 0);
  if (many > LIMITS.paint) throw Error(`the sheets of an outside have at most ${LIMITS.paint} strokes together, and not ${many}`);
  return sheets;
}

function code(io: Bits, given: readonly WallSheet[] = []): WallSheet[] {
  const flags = new Odds(4), sizes = new NumberOdds(), finishes = new Odds(16), dyes = new Dyes(), counts = new NumberOdds(), many = Math.min(SHEETS, io.count(counts, given.length)), all: WallSheet[] = [];
  const lengths: number[] = [];
  for (let n = 0; n < many; n++) {
    const one = given[n];
    all.push({
      wide: io.count(sizes, one?.wide), high: io.count(sizes, one?.high), once: !!io.bit(flags, 0, Number(!!one?.once)), windows: !!io.bit(flags, 1, Number(!!one?.windows)),
      dye: dyes.code(io, one?.dye), made: MADE[Math.min(MADE.length - 1, io.tree(finishes, 4, one && MADE.indexOf(one.made)))], strokes: [],
    });
    lengths.push(io.count(counts, one?.strokes.length));
  }
  // All of them are one list, since what comes next is told by what came before.
  const strokes = codeStrokes(io, dyes, given.flatMap((one) => one.strokes));
  let at = 0;
  for (const [n, sheet] of all.entries()) sheet.strokes = strokes.slice(at, at += lengths[n]);
  return all;
}

export function packWalls(sheets: readonly WallSheet[]): Uint8Array {
  if (!sheets.length) return new Uint8Array();
  const io = new Packer();
  code(io, sheets);
  return io.bytes();
}

/** What was packed, or nothing if it is not what an author could have written. */
export function unpackWalls(bytes: Uint8Array): WallSheet[] {
  if (!bytes.length || bytes.length > WALL_BYTES) return [];
  const io = new Unpacker(bytes), sheets = code(io);
  if (io.beyond > 8) return [];
  const within = (side: number) => side >= LEAST && side <= MOST;
  return sheets.every(({ wide, high, strokes }) => within(wide) && within(high) && strokes.every((stroke) => sound(stroke, 1, 1))) ? sheets : [];
}
