// What a page gets of a recipe (./MountRecipe) to draw and to paint it: numbers alone. They are worked out beside the page (../paint/Crew).
import { PIXELS, pixel, type Build } from './MountBuild';
import { canvas } from './MountCanvas';
import type { Recipe } from './MountRecipe';
import type { Sheet } from '../paint/Canvas';
import type { Stroke } from '../paint/Strokes';

/** Its mesh, in millimetres. `spot` is where each corner is on the mount's pictures, from 0 to 1. */
export interface Drawn { place: Float32Array; normal: Float32Array; joint: Uint8Array; part: Uint8Array; open: Float32Array; spot: Float32Array; index: Uint32Array }
/** What there is to paint, and what whoever wrote it may want to know. */
export interface MountSheet extends Sheet { notes: string[] }

export function meshOf({ charts, mesh: { place, normal, joint, part, chart, open, spot, index } }: Build): Drawn {
  const spots = chart.flatMap((which, i) => pixel(charts[which], [spot[i * 2], spot[i * 2 + 1]]).map((at) => Math.min(1, Math.max(0, at / PIXELS))));
  return { place: Float32Array.from(place), normal: Float32Array.from(normal), joint: Uint8Array.from(joint), part: Uint8Array.from(part), open: Float32Array.from(open), spot: Float32Array.from(spots), index: Uint32Array.from(index) };
}
export function sheetOf(build: Build): MountSheet {
  const sheet = canvas(build), { missed } = sheet, few = (of: number[]) => of.slice(0, 12).map((i) => i + 1).join(', ') + (of.length > 12 ? ' and more' : ''), lost = sheet.lost.reduce((sum, { tiles }) => sum + tiles, 0);
  const hidden = build.solids.map((_, i) => i).filter((i) => build.charts.every(({ solid, bare }) => solid !== i || bare)), notes: string[] = [];
  if (hidden.length) notes.push(`Nobody can see part ${few(hidden)}: they are inside of others.`);
  if (missed.length) notes.push(`Nothing is painted by paint ${few(missed)}: there is none of what they are on where they are.`);
  notes.push(...idle(build.recipe, few));
  if (lost) notes.push(`There is too much paint in one place: the last strokes were left off ${lost} small pieces.`);
  return { ...sheet, notes };
}
/** What of a file does nothing, which nobody would find out by themselves. */
function idle({ parts, paint, lamps }: Recipe, few: (of: number[]) => string): string[] {
  const which = (is: (stroke: Stroke) => boolean) => paint.flatMap((stroke, i) => (is(stroke) ? [i] : [])), told: [number[], (of: string) => string][] = [
    [which(({ mirror, from, place }) => mirror && (place === 'whole' || from === 'side' || from === 'right' || from === 'left')), (of) => `"mirror" of paint ${of} does nothing: "side" is both sides anyway, "right" and "left" are one, and what covers all of a part is everywhere.`],
    [which(({ width, marks, place }) => width !== undefined && (!!marks || place === 'whole' || place === 'disc' || place === 'text')), (of) => `"width" of paint ${of} does nothing: only a line, a ring and the border of an area have one, and marks have their own.`],
    [which(({ smooth, place, at }) => smooth && ((place !== 'line' && place !== 'area') || at.length < 3)), (of) => `"smooth" of paint ${of} does nothing: it bends a line or an area of three places or more.`],
    [which(({ round, marks, place }) => round && !marks && place !== 'line'), (of) => `"round" of paint ${of} does nothing: it is for marks, and for the ends of a line.`],
    [which(({ between, from }) => !!between && from === 'around'), (of) => `"between" of paint ${of} does nothing: what is painted "around" is kept to where it is by its places.`],
    [parts.flatMap(({ form }, i) => ((form.kind === 'loft' || form.kind === 'tube') && form.open && form.cap === 'round' ? [i] : [])), (of) => `"cap" of part ${of} does nothing: it is open.`],
    [parts.flatMap(({ form }, i) => ((form.kind === 'loft' || form.kind === 'tube') && form.open && typeof form.section !== 'string' && form.section[0][0] > 0 && form.section.every(([x]) => x >= 0) ? [i] : [])), (of) => `The section of part ${of} lies all to the right of 0, so a left half is made of it as well. If it is one sheet, have a place of it left of 0.`],
    [parts.flatMap(({ form }, i) => (form.kind === 'plate' && form.bevel > Math.abs(form.between[1] - form.between[0]) * 0.45 + 1 ? [i] : [])), (of) => `The "bevel" of part ${of} is less than you say: it goes to 0.45 of how thick it is.`],
  ];
  return [...told.flatMap(([of, say]) => (of.length ? [say(few(of))] : [])), ...(lamps.length > SHINE ? [`Only the first ${SHINE} lamps shine, and there are ${lamps.length}. Paint the others with "glow".`] : [])];
}
/** So many lamps of a mount have a glow around them (`LAMPS` in ./MountEffects). */
const SHINE = 3;
