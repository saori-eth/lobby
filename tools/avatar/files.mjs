// The files of whoever makes an avatar: their sculpt.mjs, and in .work what was made of it, which takes a while to make.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** What is wrong is told in words, on the last line, and ends it all. */
export function stop(why) {
  console.log(`WRONG: ${why}`);
  process.exit(1);
}

/** What is in a sculpt.mjs. What is wrong with it is told with the line it is on. */
export async function readSculpt(folder) {
  const { jointed, listed } = await import('./sculpt.ts'), file = join(folder, 'sculpt.mjs'), url = pathToFileURL(file).href;
  if (!existsSync(file)) throw new Error('There is no sculpt.mjs in this folder. Copy tools/avatar/starter.mjs here under that name to begin from.');
  try {
    const { default: make, joints } = await import(url);
    return { parts: listed(make), joints: jointed(joints) };
  } catch (error) {
    const line = String(error.stack).split('\n').find((one) => one.includes(url))?.match(/:(\d+):\d+\)?$/)?.[1];
    throw new Error(`sculpt.mjs${line ? `, line ${line}` : ''}: ${error.message}`);
  }
}

/** A few long rows of numbers as one file, and back. */
const HEAD = 1024;
const packed = (rows) => {
  const list = Object.entries(rows).map(([name, row]) => [name, row.constructor.name, row.length]);
  return Buffer.concat([Buffer.from(JSON.stringify(list).padEnd(HEAD)), ...Object.values(rows).map((row) => Buffer.from(row.buffer, row.byteOffset, row.byteLength))]);
};
const unpacked = (all) => {
  const rows = {};
  let at = HEAD;
  for (const [name, type, length] of JSON.parse(all.subarray(0, HEAD))) {
    const Row = globalThis[type], bytes = length * Row.BYTES_PER_ELEMENT;
    rows[name] = new Row(new Uint8Array(all.subarray(at, at + bytes)).buffer);
    at += bytes;
  }
  return rows;
};

export class Work {
  #folder;
  #sculpt;
  constructor(folder) {
    this.#folder = join(folder, '.work');
    this.#sculpt = join(folder, 'sculpt.mjs');
    mkdirSync(this.#folder, { recursive: true });
  }
  path(name) { return join(this.#folder, name); }
  has(name) { return existsSync(this.path(name)); }
  read(name) { return unpacked(readFileSync(this.path(name))); }
  write(name, rows) { writeFileSync(this.path(name), packed(rows)); }

  /** When sculpt.mjs was last changed. */
  get #stamp() { return String(statSync(this.#sculpt).mtimeMs); }
  /** Notes which sculpt.mjs something was made of. */
  sign(name) { writeFileSync(this.path(`${name}.of`), this.#stamp); }
  /** Whether sculpt.mjs has changed since. */
  old(name) { return !this.has(`${name}.of`) || readFileSync(this.path(`${name}.of`), 'utf8') !== this.#stamp; }
}
