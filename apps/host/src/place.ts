// Where the host's block stands: what a person is told of it, and the small file that remembers it.
//
// The file lies beside the key file, because an identity has one block: `<key file>.place.json`, with
//
//     { "corner": [2, -16], "size": [8, 4, 8], "near": null }
//
// `corner` is the corner with the lowest x and z, `size` what block.json said (x, y, z), and `near` the
// point `--near` gave when the place was found, or null. It is written only when a node has granted the
// claim. It holds no secret, and a host without it just looks for a new place.

import { readFile } from 'node:fs/promises';
import { renameSync, writeFileSync } from 'node:fs';

import { lookAt, middleOf, sideFacingStart } from '../../../engine/host/place.ts';

import { claimedBox } from './args.ts';
import { codeOf } from './errors.ts';
import type { PlaceSaid } from './journal.ts';
import type { Box, Placed } from './types.ts';

/** What the file remembers. */
export interface Kept {
  corner: [x: number, z: number];
  size: [x: number, y: number, z: number];
  near: [x: number, z: number] | null;
}

/** The file that remembers where the block of the identity in `keyFile` stands. */
export const placeFile = (keyFile: string): string => `${keyFile}.place.json`;

/**
 * Reads the file at `path`. `undefined` if it is not there, and also if it does not hold a place a block can
 * stand at: `warn` is then told so in one line.
 */
export async function readPlace(path: string, warn: (line: string) => void): Promise<Kept | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') warn(`${path} cannot be read (${codeOf(error)}), so where the block stood is not known`);
    return undefined;
  }
  try {
    const { corner, size, near } = JSON.parse(text) as Record<string, unknown>;
    const numbers = (list: unknown, length: number, fits: (number: unknown) => boolean): boolean =>
      Array.isArray(list) && list.length === length && list.every(fits);
    // A corner is counted in 32 bits.
    const whole = (number: unknown): boolean => Number.isInteger(number) && (number as number) === ((number as number) | 0);
    if (numbers(corner, 2, whole) && numbers(size, 3, whole) && (near === null || numbers(near, 2, Number.isFinite))) {
      const kept = { corner, size, near } as Kept;
      // It throws for a box that no block may have there.
      claimedBox(kept.corner, kept.size);
      if (kept.size.every((side) => side >= 1)) return kept;
    }
  } catch {
    // It is said below.
  }
  warn(`${path} is damaged and is ignored: it does not say where the block stood`);
  return undefined;
}

/** Writes the file at `path`, whole or not at all. `warn` is told if it cannot be written. */
export function keepPlace(path: string, kept: Kept, warn: (line: string) => void): void {
  try {
    writeFileSync(`${path}.new`, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
    renameSync(`${path}.new`, path);
  } catch (error) {
    warn(`${path} cannot be written (${codeOf(error)}): started again, the host will not know where its block stood`);
  }
}

/** Where a block stands, in the words a host says it in. `neighbours` are the other blocks near it, and `page` is the address of the world's page. */
export function placeSaid(placed: Placed, neighbours: Box[], page: string): PlaceSaid {
  const { box, how, from, why } = placed;
  const faces = sideFacingStart(box);
  const metres = Math.round(Math.hypot(...middleOf(box)));
  const url = new URL(page);
  url.search += `${url.search === '' ? '' : '&'}at=${lookAt(box, faces, neighbours).join(',')}`;
  const look = url.href;
  const [x, z, width, depth, height] = box;
  const here = `The block stands at ${x},${z}`;
  const left = from === undefined ? '' : `${from[0]},${from[1]}`;
  const came = {
    given: `${here}, where --corner puts it.`,
    new: `${here}, a new place.`,
    back: `${here}, where it stood before.`,
    moved: {
      taken: `The block has moved to ${x},${z}: another block has taken its ground at ${left}.`,
      size: `The block has moved to ${x},${z} from ${left}: its size is not what it was.`,
      silent: `The block has moved to ${x},${z}: the node that decides over its ground at ${left} does not answer.`,
    }[why ?? 'taken'],
  }[how];
  const text =
    `${came} That is its corner with the lowest x and z; it is ${width} m along x, ${depth} m along z and ${height} m high. ` +
    `Its ${faces} side faces the start of the world, ${metres} m away: that is the side for the door. To stand in front of it, open ${look}`;
  return { how, ...(from === undefined ? {} : { from }), ...(why === undefined ? {} : { why }), faces, metres, look, text };
}
