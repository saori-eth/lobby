// What is in somebody's sculpt.mjs: its parts, what each is made of and moves with, and the triangles of each in full detail.
import { NEEDED, WITH, type Joints, type With } from '../../packages/engine/extras/sculpt/SculptBones';
import { dyeOf, MADE, type Made } from '../../packages/engine/extras/sculpt/SculptStrokes';
import { meshed } from './net';
import { shapes, type Form, type Solid } from './solid';

export interface Options {
  with: With | With[];
  /** How small a detail can be: how wide the cells of its surface are, in millimetres. */
  fine?: number;
  /** How much more than others it keeps of its shape when it is cut down: 1, and 2 for skin, since faces and hands are looked at. */
  keep?: number;
}
export interface Part {
  name: string;
  dye: number;
  made: Made;
  moves: With[];
  fine: number;
  keep: number;
  of: (Solid | Form)[];
}
export type Tools = typeof shapes & { part(name: string, color: string, finish: Made, options: Options, ...of: (Solid | Form)[]): void };

/** More than these are hard to tell apart, and each takes triangles from the others. */
const PARTS = 40;

/** Runs a sculpt, and gives what its parts are made of. */
export function listed(make: (tools: Tools) => void): Part[] {
  if (typeof make !== 'function') throw new Error('A sculpt exports one function: export default ({ part, ball, join }) => { ... };');
  const parts: Part[] = [];
  const part: Tools['part'] = (name, color, finish, options, ...of) => {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`A part has a name of small letters: ${JSON.stringify(name)}.`);
    if (parts.some((one) => one.name === name)) throw new Error(`There are two parts with the name ${name}. Hand all of its solids to one part().`);
    if (!MADE.includes(finish)) throw new Error(`Choose the finish of ${name} from ${MADE.join(', ')}.`);
    const { with: moves, fine = 1.6, keep = finish === 'skin' ? 2 : 1, ...more } = options ?? {}, follows = [moves ?? []].flat();
    if (!follows.length || follows.some((one) => !WITH.includes(one))) throw new Error(`Say what ${name} moves with: { with: ['body', 'arms'] }, from ${WITH.join(', ')}.`);
    if (Object.keys(more).length) throw new Error(`${name} has no option ${Object.keys(more)[0]}. There are with, fine and keep.`);
    if (!(fine >= 0.6 && fine <= 10) || !(keep >= 0.2 && keep <= 10)) throw new Error(`For ${name}, fine is from 0.6 to 10 millimetres and keep from 0.2 to 10.`);
    const list = of.flat() as (Solid | Form)[];
    if (!list.length || list.some((one) => !one || (typeof (one as Solid).d !== 'function' && !(one as Form).index))) throw new Error(`After its options ${name} has solids or locks.`);
    parts.push({ name, dye: dyeOf(color, `The colour of ${name}`), made: finish, moves: follows, fine, keep, of: list });
  };
  make({ ...shapes, part });
  if (!parts.length) throw new Error('The sculpt has no part.');
  if (parts.length > PARTS) throw new Error(`Use at most ${PARTS} parts, and not ${parts.length}.`);
  return parts;
}

/** The joints that a sculpt exports beside its function. */
export function jointed(joints: Partial<Joints> | undefined): Joints {
  for (const name of NEEDED) {
    const one = joints?.[name];
    if (!Array.isArray(one) || one.length !== 3 || !one.every(Number.isFinite)) throw new Error(`It exports joints, and there is no ${name} in it: three numbers, on the character's right. See --help joints.`);
  }
  return joints as Joints;
}

/** All triangles of a part. */
export function formOf({ name, of, fine }: Part): Form {
  const forms = of.map((one) => ('index' in one ? one : meshed(one, fine)));
  const n = forms.reduce((s, { at }) => s + at.length, 0);
  const at = new Float32Array(n);
  const normal = new Float32Array(n);
  const index: number[] = [];
  let base = 0;
  for (const one of forms) {
    at.set(one.at, base);
    normal.set(one.normal, base);
    for (const i of one.index) index.push(i + base / 3);
    base += one.at.length;
  }
  if (!index.length) throw new Error(`There is nothing to ${name}: its solids cut each other away.`);
  return { at, normal, index: Uint32Array.from(index) };
}
